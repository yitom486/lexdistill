use lexdistill_storage::desktop::evidence::GenerationRead;
use serde_json::json;

#[test]
fn no_client_authority_over_generation_reads() {
    for value in [
        json!({"kind":"list","userId":"other"}),
        json!({"kind":"paper","view":"review","taskId":"a","paperId":"b","reviewed":true}),
        json!({"kind":"paper","view":"full","taskId":"a","paperId":"b"}),
        json!({"kind":"task","taskId":"a","now":1}),
    ] {
        assert!(serde_json::from_value::<GenerationRead>(value).is_err());
    }
}
