//! Rasterize selected physical pages, including the existing text layer exactly once.
//! Invoke in the disposable PDF worker. No paths or credentials are passed in.
use base64::{Engine, engine::general_purpose::STANDARD};
use hayro::{
    PixmapSettings, RenderCache, hayro_syntax::Pdf, vello_cpu::color::palette::css::WHITE,
};
use image::{ImageBuffer, Rgba, codecs::jpeg::JpegEncoder};
use lexdistill_storage::desktop::textbooks::{DocumentImport, PdfFailure};

pub fn render(bytes: Vec<u8>, first: u32, last: u32) -> Result<Vec<String>, PdfFailure> {
    if first == 0 || last < first || last - first >= 4 || last > 10000 {
        return Err(PdfFailure::Range);
    }
    let count = DocumentImport::scan_page_count(&bytes)?;
    if last as usize > count {
        return Err(PdfFailure::Range);
    }
    let pdf = Pdf::new(bytes).map_err(|_| PdfFailure::Invalid)?;
    let pages = pdf.pages();
    if pages.len() != count {
        return Err(PdfFailure::Invalid);
    }
    let cache = RenderCache::new();
    let mut total = 0;
    let mut images = vec![];
    for page in &pages[first as usize - 1..last as usize] {
        let (w, h) = page.render_dimensions();
        if ![w, h].iter().all(|d| (1.0..=20000.0).contains(d)) {
            return Err(PdfFailure::Invalid);
        }
        let scale = (1800.0 / w.max(h)).min(4.0);
        if w.min(h) * scale < 96.0 {
            return Err(PdfFailure::Unreadable);
        }
        let pixmap = hayro::render(
            page,
            &cache,
            &Default::default(),
            &Default::default(),
            &PixmapSettings {
                x_scale: scale,
                y_scale: scale,
                bg_color: WHITE,
            },
        );
        // The renderer already composites onto white. Let the JPEG encoder read
        // RGB from the borrowed RGBA pixels a block at a time.
        let frame = ImageBuffer::<Rgba<u8>, _>::from_raw(
            pixmap.width().into(),
            pixmap.height().into(),
            pixmap.data_as_u8_slice(),
        )
        .ok_or(PdfFailure::Worker)?;
        let mut jpeg = Vec::new();
        JpegEncoder::new_with_quality(&mut jpeg, 88)
            .encode_image(&frame)
            .map_err(|_| PdfFailure::Worker)?;
        drop(pixmap);
        let image = STANDARD.encode(jpeg);
        total += image.len();
        if total > 8 * 1024 * 1024 {
            return Err(PdfFailure::Large);
        }
        images.push(image);
    }
    Ok(images)
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::{Document, Object, Stream, dictionary};

    fn fixture() -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let parent = doc.new_object_id();
        let font =
            doc.add_object(dictionary! {"Type"=>"Font","Subtype"=>"Type1","BaseFont"=>"Helvetica"});
        let image=doc.add_object(Stream::new(dictionary!{"Type"=>"XObject","Subtype"=>"Image","Width"=>2,"Height"=>2,"ColorSpace"=>"DeviceGray","BitsPerComponent"=>8},vec![0;4]));
        let mut children = Vec::new();
        for line in ["", "BT /F1 16 Tf 10 108 Td (Read the label) Tj ET"] {
            let content = doc.add_object(Stream::new(
                dictionary! {},
                format!("q 60 0 0 60 20 20 cm /Photo Do Q {line}").into_bytes(),
            ));
            let page=doc.add_object(dictionary!{"Type"=>"Page","Parent"=>parent,"Contents"=>content,"MediaBox"=>vec![0.into(),0.into(),180.into(),140.into()],"Resources"=>dictionary!{"Font"=>dictionary!{"F1"=>font},"XObject"=>dictionary!{"Photo"=>image}}});
            children.push(Object::Reference(page));
        }
        doc.objects.insert(
            parent,
            dictionary! {"Type"=>"Pages","Kids"=>children,"Count"=>2}.into(),
        );
        let root = doc.add_object(dictionary! {"Type"=>"Catalog","Pages"=>parent});
        doc.trailer.set("Root", root);
        let mut bytes = vec![];
        doc.save_to(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn image_only_and_mixed_pages_are_rendered_in_physical_order() {
        for range in [(0, 1), (2, 1), (1, 3), (1, 5)] {
            assert!(render(fixture(), range.0, range.1).is_err());
        }
        let images = render(fixture(), 1, 2).unwrap();
        assert_eq!(images.len(), 2);
        assert_eq!(render(fixture(), 2, 2).unwrap(), [images[1].clone()]);
        for (index, image) in images.iter().enumerate() {
            let frame = image::load_from_memory(&STANDARD.decode(image).unwrap())
                .unwrap()
                .into_luma8();
            assert!(frame.get_pixel(160, 400)[0] < 30);
            let heading = frame.rows().take(160).flatten().any(|p| p[0] < 60);
            assert_eq!(heading, index == 1);
        }
    }
}
