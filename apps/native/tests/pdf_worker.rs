//! Exercise the installed host's stdio boundary without a display or a profile.
use lexdistill_storage::desktop::textbooks::PdfFailure;
use lopdf::{Document, Stream, dictionary};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn lesson() -> Vec<u8> {
    let mut doc = Document::with_version("1.5");
    let pages = doc.new_object_id();
    let font =
        doc.add_object(dictionary! {"Type"=>"Font","Subtype"=>"Type1","BaseFont"=>"Helvetica"});
    let text = doc.add_object(Stream::new(
        dictionary! {},
        b"BT /F1 14 Tf 14 60 Td (We read a book.) Tj ET".to_vec(),
    ));
    let page = doc.add_object(dictionary! {
        "Type"=>"Page","Parent"=>pages,"Contents"=>text,
        "MediaBox"=>vec![0.into(),0.into(),180.into(),140.into()],
        "Resources"=>dictionary!{"Font"=>dictionary!{"F1"=>font}}
    });
    doc.objects.insert(
        pages,
        dictionary! {"Type"=>"Pages","Kids"=>vec![page.into()],"Count"=>1}.into(),
    );
    let root = doc.add_object(dictionary! {"Type"=>"Catalog","Pages"=>pages});
    doc.trailer.set("Root", root);
    let mut pdf = vec![];
    doc.save_to(&mut pdf).unwrap();
    pdf
}

#[test]
fn pdf_workers_handle_text_images_ranges_and_bad_input_without_a_profile() {
    let dir = tempfile::tempdir().unwrap();
    let worker = |args: &[&str], input: &[u8]| {
        let mut child = Command::new(env!("CARGO_BIN_EXE_lexdistill-native"))
            .args(args)
            .current_dir(dir.path())
            .env("HOME", dir.path())
            .env("XDG_DATA_HOME", dir.path())
            .env_remove("DISPLAY")
            .env_remove("WAYLAND_DISPLAY")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(input).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        serde_json::from_slice::<Result<Vec<String>, PdfFailure>>(&output.stdout).unwrap()
    };
    let pdf = lesson();
    let text = worker(&["--pdf-text-stdio"], &pdf).unwrap();
    assert_eq!(text.len(), 1);
    assert!(text[0].contains("We read a book."));
    let images = worker(&["--pdf-render-stdio", "1", "1"], &pdf).unwrap();
    assert_eq!(images.len(), 1);
    assert!(images[0].starts_with("/9j/"));
    assert!(matches!(
        worker(&["--pdf-render-stdio", "1", "2"], &pdf),
        Err(PdfFailure::Range)
    ));
    assert!(matches!(
        worker(&["--pdf-text-stdio"], b"bad file"),
        Err(PdfFailure::Invalid)
    ));
    assert_eq!(dir.path().read_dir().unwrap().count(), 0);
}
