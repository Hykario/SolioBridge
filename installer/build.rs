use image::imageops::FilterType;
use std::{env, fs, io::Cursor, path::PathBuf};

fn main() {
    println!("cargo:rustc-check-cfg=cfg(solio_matter)");
    println!("cargo:rerun-if-env-changed=SOLIO_MATTER_BUNDLE");
    if let Some(path) = env::var_os("SOLIO_MATTER_BUNDLE") {
        let path = PathBuf::from(path);
        assert!(
            path.is_absolute() && path.is_file(),
            "Specify an absolute path to the Matter bundle"
        );
        println!("cargo:rerun-if-changed={}", path.display());
        println!("cargo:rustc-cfg=solio_matter");
    }
    println!("cargo:rerun-if-changed=../docs/assets/soliobridge.png");
    println!("cargo:rerun-if-changed=build.rs");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }
    // A group icon gives Explorer, the taskbar and high-DPI displays native sizes.
    let source = image::open("../docs/assets/soliobridge.png").unwrap();
    let sizes = [16u32, 20, 24, 32, 40, 48, 64, 96, 128, 256];
    let mut ico = vec![0, 0, 1, 0, sizes.len() as u8, 0];
    let mut images = Vec::new();
    for size in sizes {
        let mut bytes = Cursor::new(Vec::new());
        source
            .resize_exact(size, size, FilterType::Lanczos3)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let data = bytes.into_inner();
        ico.extend_from_slice(&[size as u8, size as u8, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(data.len() as u32).to_le_bytes());
        ico.extend_from_slice(&((6 + 16 * sizes.len() + images.len()) as u32).to_le_bytes());
        images.extend_from_slice(&data);
    }
    ico.extend(images);
    let path = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("soliobridge.ico");
    fs::write(&path, ico).unwrap();
    winresource::WindowsResource::new()
        .set_icon(&path.to_string_lossy().replace('\\', "/"))
        .set("ProductName", "SolioBridge")
        .set("FileDescription", "SolioBridge Installer")
        .set("OriginalFilename", "SolioBridge-Installer.exe")
        .compile()
        .expect("Windows application icon is required");
}
