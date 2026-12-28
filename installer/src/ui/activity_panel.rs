use super::*;

pub(super) fn semibold(s: impl Into<String>, size: f32, color: Color32) -> RichText {
    text(s, size, color).family(FontFamily::Name("Semibold".into()))
}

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

fn completed_row(ui: &mut Ui, start: Instant, entry: &Update) {
    ui.horizontal_top(|ui| {
        let (mark, _) = ui.allocate_exact_size(vec2(16., 21.), Sense::hover());
        let c = mark.center();
        ui.painter().add(Shape::line(
            vec![c + vec2(-5., 0.), c + vec2(-1.5, 3.5), c + vec2(5., -4.)],
            Stroke::new(2.0_f32, GREEN),
        ));
        let timestamp = clock(entry.at.saturating_duration_since(start));
        ui.label(text(timestamp, 14., TEXT).monospace());
        ui.add(Label::new(text(entry.label, 15., INK)).wrap());
    });
}

pub(super) fn recent(ui: &mut Ui, activity: &Activity, show_history: &mut bool) {
    let count = activity.completed.len();
    if count == 0 {
        return;
    }
    ui.scope(|ui| {
        ui.spacing_mut().interact_size.y = 22.;
        ui.spacing_mut().item_spacing.y = 5.;
        ui.horizontal(|ui| {
            ui.label(semibold("Recent activity", 16., INK));
            ui.with_layout(Layout::right_to_left(Align::Center), |ui| {
                if ui
                    .link(semibold(format!("View all ({count})"), 15., BLUE))
                    .clicked()
                {
                    *show_history = true;
                }
            });
        });
        let rows = if ui.ctx().screen_rect().height() < 620. {
            3
        } else {
            4
        };
        for entry in activity.completed.iter().rev().take(rows) {
            completed_row(ui, activity.start, entry);
        }
    });
}

pub(super) fn history_window(ctx: &Context, activity: &Activity, show: &mut bool) {
    if !*show {
        return;
    }
    Window::new("Installer activity")
        .open(show)
        .default_width(550.)
        .min_width(330.)
        .default_height(420.)
        .collapsible(false)
        .vscroll(true)
        .show(ctx, |ui| {
            ui.spacing_mut().interact_size.y = 22.;
            ui.spacing_mut().item_spacing.y = 7.;
            if let Some(active) = activity.current {
                let label = if activity.end.is_some() {
                    "Last activity"
                } else {
                    "Current activity"
                };
                ui.label(semibold(label, 14., BLUE));
                ui.label(semibold(active.detail(), 17., INK));
                ui.separator();
            }
            ui.label(semibold("Completed checks and tasks", 16., INK));
            ui.label(text(
                "Times are measured from the start of this run. Newest first.",
                14.,
                TEXT,
            ));
            for entry in activity.completed.iter().rev() {
                completed_row(ui, activity.start, entry);
            }
        });
}

#[cfg(test)]
mod tests {
    use super::*;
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
