//! Opt-in, synthetic inputs only. No signed-in model is contacted by normal CI.
use super::*;
use std::{env, process::Command};

async fn run(p: &QuestionPreview, id: &str) -> Value {
    let dir = tempdir().unwrap();
    let mut host = Command::new(env::var_os("LEXDISTILL_TEST_NATIVE_HOST").expect("native host"));
    host.arg("--agent-stdio").current_dir(dir.path());
    let (_stop, rx) = watch::channel(false);
    let job = begin(p, id);
    let outcome = isolated_text(host, None, None, prompt(p), rx).await;
    let result = finish(&job, outcome, false).unwrap();
    println!("{id} {result}");
    result
}

#[tokio::test]
#[ignore = "requires explicit LEXDISTILL_LIVE_ASSESSMENT=1, native host and up to seven signed-in Codex calls"]
async fn live_assessment_samples() {
    assert_eq!(env::var("LEXDISTILL_LIVE_ASSESSMENT").as_deref(), Ok("1"));
    let dir = tempdir().unwrap();
    let path = &dir.path().join("samples.db");
    for (lang, text) in [
        (
            En,
            "The town library opens at nine on weekdays. On Saturdays it opens at ten and closes at four. It is closed on Sundays.",
        ),
        (
            Ja,
            "日曜日は雨だったので、葵さんは公園へ行かず、図書館で本を二冊借りました。月曜日には学校へ行きました。",
        ),
        (
            Ko,
            "민수는 어제 버스를 타지 않고 지하철로 학교에 갔습니다. 오늘은 날씨가 좋아서 친구와 함께 걸어갔습니다.",
        ),
    ] {
        let mut input = sample();
        input["text"] = json!(text);
        let p = setup(path, lang, input);
        let receipt = run(&p, "generate").await;
        let id = receipt["versionIds"][0].as_str().unwrap();
        let b = preview(path, lang, QuestionSource::Blind(id.into())).unwrap();
        let result = run(&b, "blind").await;
        let pending = data(path, lang, Read::Pending);
        assert_eq!(pending["items"].as_array().unwrap().len(), 1);
        let item = &pending["items"][0];
        assert_eq!(item["versionId"], id);
        assert_eq!(item["blind"], result);
        println!(
            "{lang:?} {} {} {}",
            item["provenance"]["model"], item["content"], item["provenance"]["evidence"]
        );
    }
    let spec = json!({"language":"en","title":"sample","version":"1","source":"local","materials":"unopened",
        "rows":[{"skillId":"en.reading.detail","type":"choice","level":"A2","count":1,"points":1},
        {"skillId":"en.vocab","type":"fill","level":null,"count":1,"points":1}]});
    let report = plan_syllabus(path, En, &spec).unwrap().0;
    let p = preview(
        path,
        En,
        QuestionSource::Syllabus {
            syllabus: spec,
            token: report["token"].as_str().unwrap().into(),
        },
    )
    .unwrap();
    let batch = run(&p, "supplement").await;
    assert_eq!(batch["versionIds"].as_array().unwrap().len(), 2);
    let pending = data(path, En, Read::Pending);
    assert_eq!(pending["items"].as_array().unwrap().len(), 3);
    for q in pending["items"].as_array().unwrap() {
        if q["provenance"]["parser"] == "syllabus-ai-v1" {
            println!(
                "supplement {} {} {}",
                q["provenance"]["model"], q["content"], q["provenance"]["evidence"]
            );
        }
    }
}
