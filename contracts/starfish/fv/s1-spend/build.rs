//! Copies ../../spend/src into OUT_DIR, with lib.rs's inner doc comments made plain comments so src/lib.rs can include! it (the
//! sources themselves are not changed: they are the pinned guest's).
use std::{fs, path::Path};

fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for e in fs::read_dir(from).unwrap() {
        let e = e.unwrap();
        let (src, dst) = (e.path(), to.join(e.file_name()));
        if src.is_dir() { copy(&src, &dst) } else { fs::copy(&src, &dst).unwrap(); }
    }
}

fn main() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../spend/src");
    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("src");
    let _ = fs::remove_dir_all(&out);
    copy(&src, &out);
    let lib = fs::read_to_string(src.join("lib.rs")).unwrap();
    let lib: String = lib.lines().map(|l| if l.starts_with("//!") { format!("//{}\n", &l[3..]) } else { format!("{l}\n") }).collect();
    fs::write(out.join("lib.rs"), lib).unwrap();
    println!("cargo:rerun-if-changed=../../spend/src");
}
