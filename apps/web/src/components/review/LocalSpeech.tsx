import { useState } from 'react';
import { useTtsDefaultsQuery } from '../../queries/tts-defaults.js';
import { useTtsStore } from '../../stores/useTtsStore.js';
import { localSpeechReady } from '../../utils/audio.js';
import { TtsPreviewBar } from '../tts/TtsPreviewBar.js';
import { Button } from '../ui/button.js';
import { Input } from '../ui/input.js';

export default function LocalSpeech({ lang }: { lang: 'EN' | 'JA' | 'KO' }) {
  const [text, setText] = useState('');
  const defaults = useTtsDefaultsQuery();
  const settings = useTtsStore();
  const {
    preferredService, setPreferredService, localBaseUrl, setLocalBaseUrl,
    setModelId, setVoiceId, stop, setLocalVoice,
  } = settings;
  const override = settings.localVoices[lang];
  const { modelId, voiceId } = override ?? settings;
  const name = { EN: '英语', JA: '日语', KO: '韩语' }[lang];
  const enabled = preferredService === 'local';
  const ready = localSpeechReady(settings, lang);
  return (
    <section aria-label="本机语音" className="space-y-3 rounded-2xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="font-semibold">本机语音</h2>
        <Button variant="outline" onClick={() => {
          stop();
          setPreferredService(enabled ? '' : 'local');
        }}>{enabled ? '切回默认语音服务' : '使用本机语音服务'}</Button>
      </div>
      <p className="text-sm text-ink-muted">需自行启动兼容 OpenAI 的语音服务，支持 /v1/audio/speech 和 16 位 PCM WAV。仅连接本机 HTTP 地址，点击试听或卡片发音才发送文字。</p>
      {enabled && <>
        <div className="grid gap-3 md:grid-cols-2">
          <Input label="本机语音服务地址" className="md:col-span-2" autoComplete="off"
            value={localBaseUrl} onChange={setLocalBaseUrl} placeholder="http://127.0.0.1:8000/v1" />
          <div className="flex flex-wrap items-center justify-between gap-2 md:col-span-2">
            <span>{override ? name + '专用模型和音色' : '通用模型和音色'}</span>
            <Button variant="outline" onClick={() => {
              stop();
              setLocalVoice(lang, override ? null : { modelId, voiceId });
            }}>{override ? '恢复通用设置' : '单独设置' + name}</Button>
          </div>
          <Input label="语音模型 ID" value={modelId}
            onChange={override ? value => setLocalVoice(lang, { modelId: value, voiceId }) : setModelId} />
          <Input label="音色 ID" value={voiceId}
            onChange={override ? value => setLocalVoice(lang, { modelId, voiceId: value }) : setVoiceId} />
        </div>
        {defaults.isError && <p role="alert">默认试音文案读取失败，可输入文字试听。</p>}
        {ready ? <TtsPreviewBar lang={lang} serverText={defaults.data?.previewTexts[lang.toLowerCase()] ?? ''}
          userText={text} onUserTextChange={setText} /> :
          <p role="status">请填写服务地址、模型和音色，完成后可在卡片上听发音。</p>}
      </>}
    </section>
  );
}
