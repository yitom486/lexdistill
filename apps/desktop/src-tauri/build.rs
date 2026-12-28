use std::{env, path::PathBuf, process::Command};

fn main() {
    // Embed public catalogs only, never a developer database or credentials.
    for input in [
        "../../../bun.lock",
        "../../gateway/package.json",
        "../../../packages/speech/src/preview-texts.ts",
        "../../../packages/speech/src/index.ts",
        "../scripts/morphology-rules.ts",
        "../../../packages/lexicon/src/morphology",
        "../../../packages/lexicon/src/sources/yomitan.ts",
        "../../gateway/src/modules/dictionary/application/dictionary-packages.ts",
        "../../../packages/storage-sqlite/src/ddl.ts",
        "../../../packages/learner-core/src/course-units.ts",
        "../../../packages/learner-core/src/level.ts",
        "../../../packages/learner-core/src/skill-gate.ts",
        "../scripts/evidence-catalog.ts",
        "../../gateway/src/modules/curriculum/application/content-language-policy.ts",
        "../../gateway/src/modules/curriculum/application/reading-template.ts",
        "../../gateway/src/modules/practice/tools/practice-rule-feedback.ts",
        "../../gateway/src/modules/learning-progress/application/practice-reason.ts",
        "../../gateway/src/modules/learning-progress/assessment/reading-checks.ts",
        "../../gateway/src/modules/learning-progress/persistence/evidence-hash.ts",
        "../../../packages/learning/src/practice/choice-quality.ts",
        "../../../packages/learning/src/practice/draft-quality.ts",
        "../../gateway/src/infrastructure/acp/text-limits.ts",
        "../../gateway/src/modules/learning-progress/domain/reading-review.ts",
        "../../gateway/src/modules/question-generation/presets.ts",
        "../../../packages/learning/src/practice/practice-plan.ts",
        "../../../packages/learning/src/practice-proposal.ts",
        "../../../packages/learning/src/practice/question-assembly.ts",
        "../../../packages/learning/src/practice/assessment-blueprint.ts",
        "../../../packages/learning/src/practice/pool-mapping.ts",
        "../../gateway/src/modules/learning-content/application/actions/shared.ts",
        "../../../packages/protocol/src/schemas",
        "../../../packages/document-model/src",
        "../../gateway/src/modules/learning-progress/domain/exam-practice.ts",
        "../../gateway/src/modules/learning-progress/domain/warmup-items.ts",
        "../../../packages/learner-core/src/vocab-gate.ts",
        "../../../packages/storage-sqlite/src/seeds",
        "../../../packages/storage-sqlite/src/adapters/dictionary/wordlists.ts",
        "../../../packages/storage-sqlite/src/migrations",
        "../../../packages/flashcards/src/starter-cards.ts",
        "../../../packages/flashcards/src/render/card-templates.ts",
    ] {
        println!("cargo:rerun-if-changed={input}");
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for (script, name) in [
        ("../scripts/review-catalog.ts", "review-catalog.json"),
        ("../../gateway/scripts/tts-catalog.ts", "tts-catalog.json"),
    ] {
        println!("cargo:rerun-if-changed={script}");
        let status = Command::new("bun")
            .arg(script)
            .arg(out.join(name))
            .status()
            .expect("Bun is required at build time to export the desktop catalogs");
        assert!(status.success(), "failed to export {name}");
    }
    tauri_build::build()
}
