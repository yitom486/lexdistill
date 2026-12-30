//! Local synthesis is validated and bounded by the shared runtime. The audio
//! device and its thread belong to this playback only, never to a chat turn.
use lexdistill_runtime::tts::local::{Speech, synthesize};
use lexdistill_storage::desktop::cards::Language;
use rodio::{Decoder, DeviceSinkBuilder, Player};
use serde::{Deserialize, Serialize};
use std::{
    io::{Cursor, Write},
    path::{Path, PathBuf},
    thread,
    time::Duration,
};
use tokio::sync::oneshot;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub endpoint: String,
    pub model: String,
    pub voice: String,
    pub speed: f64,
}

impl Settings {
    fn file(dir: &Path, lang: Language) -> PathBuf {
        dir.join(match lang {
            Language::En => "voice-en.json",
            Language::Ja => "voice-ja.json",
            Language::Ko => "voice-ko.json",
        })
    }
    pub fn load(dir: &Path, lang: Language) -> Result<Option<Self>, &'static str> {
        match std::fs::read(Self::file(dir, lang)) {
            Ok(data) => serde_json::from_slice(&data)
                .map(Some)
                .map_err(|_| "语音设置无法读取，请重新配置。"),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(_) => Err("无法读取语音设置，请检查数据目录。"),
        }
    }
    pub fn request(&self, text: &str) -> Result<Speech, &'static str> {
        let mut request = serde_json::to_value(self).map_err(|_| "无法读取语音选项。")?;
        request["text"] = text.into();
        let speech: Speech =
            serde_json::from_value(request).map_err(|_| "请检查语速和语音设置。")?;
        speech.validate()?;
        Ok(speech)
    }
    pub fn save(&self, dir: &Path, lang: Language) -> Result<(), &'static str> {
        self.request("试听")?;
        let error = "语音设置保存失败，请检查数据目录。";
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| error)?;
        serde_json::to_writer(&mut temp, self).map_err(|_| error)?;
        temp.flush().map_err(|_| error)?;
        temp.persist(Self::file(dir, lang)).map_err(|_| error)?;
        Ok(())
    }
}

type Outcome = Result<(), &'static str>;
pub struct Playback {
    cancel: Option<oneshot::Sender<()>>,
    worker: Option<thread::JoinHandle<()>>,
}

impl Playback {
    pub fn start(input: Speech) -> Result<(Self, oneshot::Receiver<Outcome>), &'static str> {
        let (cancel, mut stopped) = oneshot::channel();
        let (send, result) = oneshot::channel();
        let worker = thread::Builder::new()
            .name("lexdistill-speech".into())
            .spawn(move || {
                let result = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .map_err(|_| "无法启动语音运行时。")
                    .and_then(|rt| {
                        rt.block_on(async {
                            tokio::select! {
                                biased;
                                _=&mut stopped=>Ok(()),
                                played=play(input)=>played,
                            }
                        })
                    });
                let _ = send.send(result);
            })
            .map_err(|_| "无法启动语音任务。")?;
        Ok((
            Self {
                cancel: Some(cancel),
                worker: Some(worker),
            },
            result,
        ))
    }

    pub fn cancel(&mut self) {
        if let Some(stop) = self.cancel.take() {
            let _ = stop.send(());
        }
    }

    pub fn stopping(&self) -> bool {
        self.cancel.is_none()
    }
}

impl Drop for Playback {
    fn drop(&mut self) {
        self.cancel();
        if let Some(worker) = self.worker.take() {
            let _ = worker.join();
        }
    }
}

async fn play(input: Speech) -> Outcome {
    let wav = synthesize(input).await?;
    let source = Decoder::new_wav(Cursor::new(wav.bytes)).map_err(|_| "无法解码本机语音。")?;
    let (errors, mut status) = tokio::sync::mpsc::channel(1);
    let error = "无法使用默认音频设备，请检查系统声音设置。";
    let mut output = DeviceSinkBuilder::from_default_device()
        .map_err(|_| error)?
        .with_error_callback(move |_| {
            let _ = errors.try_send(());
        })
        .open_stream()
        .map_err(|_| error)?;
    output.log_on_drop(false);
    let player = Player::connect_new(output.mixer());
    player.append(source);
    let drain = async {
        while !player.empty() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        // Allow the final device buffer to leave the mixer before dropping it.
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    tokio::select! {
        biased;
        _=status.recv()=>Err("播放中断，请检查系统音频设备。"),
        elapsed=tokio::time::timeout(Duration::from_secs(185),drain)=>elapsed.map_err(|_|"语音播放超时。"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup(port: u16) -> Settings {
        Settings {
            endpoint: format!("http://127.0.0.1:{port}/v1"),
            model: "speak".into(),
            voice: "test".into(),
            speed: 1.25,
        }
    }

    #[test]
    fn voice_profile_rejects_external_hosts_and_is_scoped_by_language() {
        let dir = tempfile::tempdir().unwrap();
        let saved = setup(8000);
        saved.save(dir.path(), Language::En).unwrap();
        let mut invalid = setup(9000);
        invalid.endpoint = "http://example.com:1234".into();
        assert!(invalid.save(dir.path(), Language::En).is_err());
        invalid = setup(9000);
        invalid.speed = 0.;
        assert!(invalid.save(dir.path(), Language::En).is_err());
        let current = Settings::load(dir.path(), Language::En).unwrap().unwrap();
        assert_eq!(current.endpoint, saved.endpoint);
        assert_eq!(current.speed, 1.25);
        assert!(Settings::load(dir.path(), Language::Ko).unwrap().is_none());
        assert!(current.request(" ").is_err());
    }

    #[tokio::test(flavor = "current_thread")]
    async fn stop_cancels_the_inflight_local_speech_request_and_closes_its_connection() {
        use tokio::{io::AsyncReadExt, net::TcpListener, time::timeout};
        timeout(Duration::from_secs(6), async {
            let server = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let input = setup(server.local_addr().unwrap().port())
                .request("water")
                .unwrap();
            let (mut player, finished) = Playback::start(input).unwrap();
            let (mut conn, _) = server.accept().await.unwrap();
            let mut request = vec![];
            while !request.windows(5).any(|part| part == b"water") {
                assert!(conn.read_buf(&mut request).await.unwrap() > 0 && request.len() < 8192);
            }
            assert!(request.starts_with(b"POST /v1/audio/speech "));
            player.cancel();
            assert!(player.stopping());
            finished.await.unwrap().unwrap();
            drop(player);
            let mut rest = vec![];
            conn.read_to_end(&mut rest).await.unwrap();
        })
        .await
        .expect("cancellation must interrupt synthesis");
    }
}
