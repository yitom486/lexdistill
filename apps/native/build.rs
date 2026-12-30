use image::{ImageFormat, imageops::FilterType};
use std::{env, path::PathBuf};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    // At 1x the 1190px workspace reserves 258px for the progress column.
    // Decode a display-sized texture there, keeping the full asset for HiDPI.
    let banner = "assets/ridgeline.webp";
    println!("cargo:rerun-if-changed={banner}");
    let output = PathBuf::from(env::var_os("OUT_DIR").unwrap()).join("ridgeline-1x.webp");
    image::open(banner)?
        .resize(960, 320, FilterType::Lanczos3)
        .save_with_format(output, ImageFormat::WebP)?;
    Ok(())
}
