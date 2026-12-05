fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        println!("cargo:rerun-if-changed=assets/briefroom.rc");
        println!("cargo:rerun-if-changed=assets/briefroom.ico");
        embed_resource::compile("assets/briefroom.rc", embed_resource::NONE)
            .manifest_required()
            .expect("Embed the Briefroom Explorer icon");
    }
}
