//! Shared appearance and controls for all installer screens.
use eframe::egui::*;
#[cfg(windows)]
use std::path::PathBuf;

pub(super) const INK: Color32 = Color32::from_rgb(12, 32, 63);
pub(super) const BLUE: Color32 = Color32::from_rgb(0, 98, 187);
pub(super) const SOFT: Color32 = Color32::from_rgb(234, 245, 255);
pub(super) const TRACK: Color32 = Color32::from_rgb(212, 225, 238);
pub(super) const TEXT: Color32 = Color32::from_rgb(64, 84, 108);
pub(super) const GREEN: Color32 = Color32::from_rgb(0, 110, 85);
pub(super) const RED: Color32 = Color32::from_rgb(169, 50, 24);
pub(super) const WHITE: Color32 = Color32::WHITE;
pub(super) const PAGE_MARGIN: Margin = Margin::symmetric(35, 29);

pub(super) fn configure(ctx: &Context) {
    let mut fonts = FontDefinitions::default();
    let bold = FontFamily::Name("Semibold".into());
    fonts.families.insert(
        bold.clone(),
        fonts.families[&FontFamily::Proportional].clone(),
    );
    #[cfg(windows)]
    if let Some(system) = std::env::var_os("SystemRoot") {
        for (file, family) in [
            ("segoeui.ttf", FontFamily::Proportional),
            ("seguisb.ttf", bold),
        ] {
            if let Ok(bytes) = std::fs::read(PathBuf::from(&system).join("Fonts").join(file)) {
                fonts
                    .font_data
                    .insert(file.into(), FontData::from_owned(bytes).into());
                fonts
                    .families
                    .entry(family)
                    .or_default()
                    .insert(0, file.into());
            }
        }
    }
    ctx.set_fonts(fonts);
    ctx.set_visuals(Visuals::light());
    ctx.style_mut(|s| {
        s.visuals.hyperlink_color = BLUE;
        s.spacing.item_spacing = vec2(10., 7.);
        s.spacing.button_padding = vec2(15., 9.);
        s.spacing.interact_size.y = 34.;
        s.visuals.selection.bg_fill = SOFT;
        s.visuals.widgets.inactive.bg_fill = Color32::from_rgb(243, 247, 251);
        s.visuals.widgets.inactive.weak_bg_fill = Color32::from_rgb(243, 247, 251);
        s.visuals.widgets.inactive.bg_stroke =
            Stroke::new(1.0_f32, Color32::from_rgb(198, 213, 225));
        s.visuals.widgets.inactive.fg_stroke = Stroke::new(1.0_f32, INK);
    });
}

pub(super) fn semibold(s: impl Into<String>, size: f32, color: Color32) -> RichText {
    text(s, size, color).family(FontFamily::Name("Semibold".into()))
}

pub(super) fn text(s: impl Into<String>, size: f32, color: Color32) -> RichText {
    RichText::new(s).size(size).color(color)
}

pub(super) fn button(ui: &mut Ui, name: &str, color: Color32) -> Response {
    let (fg, bg) = if color == SOFT {
        (BLUE, SOFT)
    } else {
        (WHITE, color)
    };
    ui.add(
        Button::new(semibold(name, 15., fg))
            .fill(bg)
            .stroke(Stroke::NONE)
            .corner_radius(8)
            .min_size(vec2(118., 40.)),
    )
    .on_hover_cursor(CursorIcon::PointingHand)
}

pub(super) fn note(ui: &mut Ui, body: &str) {
    ui.label(text(body, 16., TEXT));
}

pub(super) fn heading(ui: &mut Ui, title: &str) {
    ui.label(semibold(title, 29., INK));
}

pub(super) fn section(ui: &mut Ui, title: &str, summary: &str) {
    heading(ui, title);
    ui.add_space(5.);
    note(ui, summary);
}

pub(super) fn progress_track(ui: &mut Ui, fraction: f32) {
    ui.scope(|ui| {
        ui.visuals_mut().extreme_bg_color = TRACK;
        // A rounded egui bar paints a small cap even when its value is zero.
        let fill = if fraction == 0. {
            Color32::TRANSPARENT
        } else {
            BLUE
        };
        ui.add(ProgressBar::new(fraction).fill(fill).desired_height(14.));
    });
}
