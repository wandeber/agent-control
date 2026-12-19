fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        println!("cargo:rerun-if-changed=src/calendar.m");
        println!("cargo:rerun-if-changed=src/telegram-keychain.m");
        cc::Build::new()
            .file("src/calendar.m")
            .file("src/telegram-keychain.m")
            .flag("-fobjc-arc")
            .flag("-fblocks")
            .flag("-mmacosx-version-min=14.0")
            .compile("desktop_calendar");
        for framework in ["EventKit", "Foundation", "LocalAuthentication", "Security"] {
            println!("cargo:rustc-link-lib=framework={framework}");
        }
    }
    tauri_build::build()
}
