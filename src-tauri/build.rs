fn main() {
    tauri_build::build();
    // 시험 실행 파일에도 공용 컨트롤 v6 매니페스트를 넣는다.
    // 없으면 창을 띄우는 시험(tests/print_pdf.rs)이 시작하자마자 0xc0000139 로 죽는다
    let os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    let env = std::env::var("CARGO_CFG_TARGET_ENV").unwrap_or_default();
    if os == "windows" && env == "msvc" {
        let manifest = std::path::Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap()).join("tests/test.manifest");
        println!("cargo:rerun-if-changed={}", manifest.display());
        println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
        println!("cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}", manifest.display());
    }
}
