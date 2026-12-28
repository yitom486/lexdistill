//! Read only ready audio belonging to this exact completed paper, in one SQLite snapshot.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GenerationAudioRead {
    language: Language,
    task_id: String,
    paper_id: String,
    material_id: String,
    mime_type: String,
    byte_length: u32,
}

impl GenerationAudioRead {
    fn validate(&self) -> Result<(), Error> {
        check(valid_id(&self.material_id) && (1..=25 * 1024 * 1024).contains(&self.byte_length))?;
        check(valid_id(&self.mime_type) && !self.mime_type.chars().any(char::is_control))?;
        let kind = self
            .mime_type
            .parse::<mime::Mime>()
            .map_err(|_| Error::Invalid)?;
        check(
            kind.type_() == mime::AUDIO
                && !kind.subtype().as_str().is_empty()
                && kind.subtype() != mime::STAR,
        )?;
        // The shared Web player wraps raw mono PCM16LE in a WAV container.
        if matches!(kind.subtype().as_str(), "pcm" | "l16") {
            check(self.byte_length.is_multiple_of(2))?;
            for (name, value) in kind.params() {
                match name.as_str() {
                    "rate" => check(
                        value
                            .as_str()
                            .parse::<u32>()
                            .is_ok_and(|r| (8000..=96000).contains(&r)),
                    )?,
                    "channels" => check(value == "1")?,
                    _ => {}
                }
            }
        }
        Ok(())
    }
}

impl Catalog {
    pub fn generation_audio(
        &self,
        path: &Path,
        user: &str,
        request: GenerationAudioRead,
        now: i64,
    ) -> Result<Vec<u8>, PrepareError> {
        check(valid_id(user))?;
        request.validate().map_err(|_| PrepareError::SavedAudio)?;
        let mut db = self.checked_reader(path)?;
        let tx = db.transaction()?;
        let history = History {
            db: &tx,
            rules: &self.evidence,
            user,
            lang: request.language,
            now,
        };
        // Reuse the same owner, question, material and frozen snapshot checks as the paper view.
        let paper = history.paper(&request.task_id, &request.paper_id, PaperView::Attempt)?;
        check(array(&paper["items"])?.iter().any(|item| {
            item["materialId"] == request.material_id && item["material"]["type"] == "LISTENING"
        }))?;
        // Compare against the displayed metadata before copying the bounded BLOB into memory.
        let bytes: Vec<u8> = tx.query_row(
            "SELECT a.audio_bytes FROM bank_audio_assets a
             JOIN generation_tasks t ON t.id=a.task_id AND t.status='COMPLETED'
             JOIN bank_materials m ON m.id=a.material_id AND m.user_id=t.user_id
             JOIN bank_listening_materials l ON l.material_id=m.id
             WHERE a.task_id=? AND t.user_id=? AND a.material_id=? AND m.language=? AND m.type='LISTENING'
               AND a.status='READY' AND a.mime_type=? AND typeof(a.audio_bytes)='blob'
               AND length(a.audio_bytes)=?",
            params![request.task_id, user, request.material_id, request.language.code(), request.mime_type, request.byte_length],
            |row| row.get(0),
        ).optional()?.ok_or(PrepareError::SavedAudio)?;
        tx.commit()?;
        Ok(bytes)
    }
}
