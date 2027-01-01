use super::theme::{progress_track, semibold, text, BLUE, GREEN, INK, SOFT, TEXT};
use crate::activity::{Activity, Kind, Update};
use eframe::egui::*;
use std::time::{Duration, Instant};

pub(super) fn clock(d: Duration) -> String {
    let seconds = d.as_secs();
    if seconds < 3600 {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    } else {
        format!(
            "{}:{:02}:{:02}",
            seconds / 3600,
            seconds / 60 % 60,
            seconds % 60
        )
    }
}

fn timing(active: Update, now: Instant) -> String {
    let elapsed = clock(now.saturating_duration_since(active.at));
    if let Kind::Retrying { deadline } = active.kind {
        // The entire probe loop has one deadline, even when the missing
        // service changes. An outstanding request may still be completing.
        let left = deadline.saturating_duration_since(now);
        if !left.is_zero() {
            let remaining = clock(Duration::from_secs(
                left.as_secs() + u64::from(left.subsec_nanos() > 0),
            ));
            return format!("{elapsed} elapsed    ·    {remaining} left for retries");
        }
    }
    format!("{elapsed} elapsed")
}

pub(super) fn live_detail(ui: &mut Ui, activity: &Activity, since: Instant) {
    let active = activity.current.unwrap_or(Update {
        label: "Preparing the next check",
        kind: Kind::Doing,
        at: since,
    });
    Frame::new()
        .fill(SOFT)
        .corner_radius(10)
        .inner_margin(Margin::symmetric(16, 12))
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            ui.spacing_mut().interact_size.y = 18.;
            ui.horizontal(|ui| {
                let (dot, _) = ui.allocate_exact_size(vec2(14., 18.), Sense::hover());
                ui.painter()
                    .circle_filled(dot.center(), 7., BLUE.gamma_multiply(0.16));
                ui.painter().circle_filled(dot.center(), 4., BLUE);
                ui.label(semibold("LIVE ACTIVITY", 13., BLUE));
                ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                    ui.label(semibold(timing(active, activity.time()), 14., TEXT));
                });
            });
            ui.label(semibold(active.detail(), 18., INK));
            if let Kind::Transfer { bytes, total } = active.kind {
                let fraction = bytes as f64 / total as f64;
                let mib = 1024. * 1024.;
                ui.horizontal(|ui| {
                    ui.label(text(
                        format!("{:.1} of {:.1} MiB", bytes as f64 / mib, total as f64 / mib),
                        16.,
                        TEXT,
                    ));
                    ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                        ui.label(semibold(format!("{}%", bytes * 100 / total), 22., INK));
                    });
                });
                progress_track(ui, fraction as f32);
            }
        });
}

pub(super) fn recent(ui: &mut Ui, activity: &Activity, footer_height: f32) {
    if activity.completed.is_empty() {
        return;
    }
    ui.scope(|ui| {
        ui.label(semibold("Recent activity", 16., INK));
        // Measure the whole column so hour-long runs and proportional digits
        // never shift the messages out of alignment.
        let mut column = Vec2::ZERO;
        let rows: Vec<_> = activity
            .completed
            .iter()
            .rev()
            .map(|entry| {
                let elapsed = clock(entry.at.saturating_duration_since(activity.start));
                let time = ui
                    .painter()
                    .layout_no_wrap(elapsed, FontId::proportional(15.), TEXT);
                column = column.max(time.size());
                (time, entry.label)
            })
            .collect();

        // Fit whole lines above the controls, even in a short window.
        let gap = 8.;
        column.y = column.y.max(18.);
        let stride = column.y + gap;
        let available = ui.available_height() - footer_height;
        let lines = ((available + gap) / stride).floor().max(2.);
        ui.spacing_mut().interact_size.y = column.y;
        ui.spacing_mut().item_spacing.y = gap;
        ui.spacing_mut().scroll = style::ScrollStyle {
            bar_width: 8.,
            handle_min_length: 20.,
            ..style::ScrollStyle::solid()
        };
        ui.visuals_mut().clip_rect_margin = 0.;
        ui.visuals_mut().extreme_bg_color = SOFT;
        ui.visuals_mut().widgets.inactive.bg_fill = Color32::from_rgb(110, 136, 164);
        ui.visuals_mut().widgets.hovered.bg_fill = TEXT;
        ui.visuals_mut().widgets.active.bg_fill = BLUE;
        ScrollArea::vertical()
            .id_salt(("activity", activity.start))
            .auto_shrink([false, true])
            .max_height(lines * stride - gap)
            .min_scrolled_height(2. * stride - gap)
            .show(ui, |ui| {
                for (time, label) in rows {
                    ui.horizontal(|ui| {
                        let (mark, _) = ui.allocate_exact_size(vec2(18., 18.), Sense::hover());
                        let c = mark.center();
                        ui.painter()
                            .circle_filled(c, 9., GREEN.gamma_multiply(0.10));
                        ui.painter().add(Shape::line(
                            vec![c + vec2(-4., 0.), c + vec2(-1., 3.), c + vec2(4., -3.)],
                            Stroke::new(1.8_f32, GREEN),
                        ));
                        ui.add_sized(column, Label::new(time));
                        ui.add(Label::new(text(label, 15., INK)).wrap());
                    });
                }
            });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ui::App;
    use eframe::egui;

    #[test]
    fn activity_uses_aligned_columns_and_scrolls_only_on_overflow() {
        let ctx = Context::default();
        let mut app = App::new(&ctx, false);
        for (seconds, label) in [(1, "First"), (8, "Second"), (61, "Third"), (3661, "Last")] {
            app.activity.record(Update {
                at: app.activity.start + Duration::from_secs(seconds),
                kind: Kind::Done,
                label,
            });
        }
        let render = |height, events| {
            ctx.run(
                RawInput {
                    screen_rect: Some(Rect::from_min_size(Pos2::ZERO, vec2(510., height))),
                    events,
                    ..Default::default()
                },
                |ctx| {
                    CentralPanel::default().show(ctx, |ui| {
                        recent(ui, &app.activity, 0.);
                    });
                },
            )
        };
        let scrollbar = |frame: &FullOutput| {
            frame
                .shapes
                .iter()
                .any(|s| matches!(&s.shape, Shape::Rect(r) if r.fill == SOFT))
        };
        let position = |frame: &FullOutput, label: &str| {
            frame.shapes.iter().find_map(|s| match &s.shape {
                Shape::Text(t) if t.galley.text() == label => {
                    assert_eq!(
                        t.galley.job.sections[0].format.font_id,
                        FontId::proportional(15.)
                    );
                    Some(t.pos)
                }
                _ => None,
            })
        };
        let full = render(220., vec![]);
        assert!(!scrollbar(&full));
        let first = position(&full, "First").unwrap();
        let last = position(&full, "Last").unwrap();
        assert_eq!(first.x, last.x);
        assert!(last.y < first.y);
        assert_eq!(position(&full, "00:01").unwrap().y, first.y);
        assert_eq!(position(&full, "1:01:01").unwrap().y, last.y);

        render(100., vec![]); // egui detects overflow before allocating the bar.
        let short = render(100., vec![]);
        assert!(scrollbar(&short));
        assert!(position(&short, "First").is_none());
        render(
            100.,
            vec![
                egui::Event::PointerMoved(last + vec2(2., 2.)),
                egui::Event::MouseWheel {
                    unit: MouseWheelUnit::Point,
                    delta: vec2(0., -1000.),
                    modifiers: Modifiers::NONE,
                },
            ],
        );
        let scrolled = render(100., vec![]);
        assert!(position(&scrolled, "First").is_some());
        assert!(position(&scrolled, "Last").is_none());
    }

    #[test]
    fn service_changes_share_one_retry_deadline() {
        let start = Instant::now();
        let deadline = start + Duration::from_secs(150);
        let wait = Update {
            label: "Waiting for the MQTT broker",
            at: start + Duration::from_secs(10),
            kind: Kind::Retrying { deadline },
        };
        assert_eq!(
            timing(wait, start + Duration::from_millis(12_500)),
            "00:02 elapsed    ·    02:18 left for retries"
        );
        assert_eq!(timing(wait, deadline), "02:20 elapsed");
        assert_eq!(clock(Duration::from_secs(3661)), "1:01:01");
    }
}
