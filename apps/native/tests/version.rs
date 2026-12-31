use std::process::Command;

#[test]
fn version_is_available_before_opening_a_window_or_a_profile() {
    let output = Command::new(env!("CARGO_BIN_EXE_lexdistill-native"))
        .arg("--version")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8(output.stdout).unwrap().trim(),
        concat!("lexdistill-native ", env!("CARGO_PKG_VERSION"))
    );
}
