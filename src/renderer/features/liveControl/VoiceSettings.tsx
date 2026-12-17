import * as Tabs from '@radix-ui/react-tabs';
import { ChevronRight, RotateCcw } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import type { LiveControlPreferences } from '../../../shared/contracts/liveControl';
import { SelectControl } from '../../components/SelectControl';
import { useLiveControl, type LivePreview } from './useLiveControl';
import './liveControl.css';

const vision = [
  ['Mini', 'SmolVLM 500M Q8', '546 MB', '8 GB', 'CPU trial or 2 GB VRAM', 'Descriptions and simple text only. Not for targeting controls.'],
  ['Light', 'Qwen3-VL 2B', '1.55 GB', '8 GB', 'CPU trial or 4 GB VRAM', 'Simple questions about the screen.'],
  ['Balanced', 'Qwen3-VL 4B', '2.95 GB', '16 GB', '6 GB VRAM', 'Reading text and locating everyday controls.'],
  ['Pro', 'Qwen3-VL 8B', '5.78 GB', '24 GB', '10–12 GB VRAM', 'Dense interfaces and small controls.'],
  ['Max', 'Qwen3-VL 32B', '20.53 GB', '48–64 GB', '32 GB VRAM', 'Complex layouts where latency is acceptable.'],
] as const;
const output = [
  ['Mini', 'Kokoro 82M Q8', '93 MB', '8 GB', 'CPU', 'Short replies in English.'],
  ['Balanced', 'Qwen3-TTS 0.6B', '2.50 GB', '16 GB', '6 GB CUDA VRAM', 'Preset voices in ten languages.'],
  ['Max', 'Qwen3-TTS 1.7B', '4.52 GB', '24 GB', '10–12 GB CUDA VRAM', 'Expressive replies in ten languages.'],
] as const;

function Candidates({ speech = false }: { speech?: boolean }) {
  return <>
    <div className="settings-title"><div>
      <h3>{speech ? 'Local speech models' : 'Local vision models'}</h3>
      <p>{speech ? 'Spoken feedback is off. No speech output engine is available in this preview.' : 'Screen reading is unavailable. This preview has no vision engine.'}</p>
      <p>Research candidates only. Download sizes and hardware estimates are unverified, for one model at a time.</p>
    </div></div>
    <div className="settings-group live-settings-rows">
      {(speech ? output : vision).map(([tier, model, size, ram, gpu, purpose]) => <details key={model}>
        <summary><div><strong>{model}</strong><small>{size} · {ram} RAM · {gpu}</small></div><span>{tier}</span><ChevronRight size={15} /></summary>
        <p>{purpose} Device compatibility and installed size are unknown. Apple Silicon shares memory between the CPU and GPU.</p>
      </details>)}
    </div>
  </>;
}

function PreviewPreferences({ preview }: { preview: LivePreview }) {
  const { state: { source, preferences, session, issue }, send, error } = preview;
  const [saving, setSaving] = useState(false);
  const quickCommands = useId();
  const active = session && session.phase !== 'stopped';
  const scale = Math.round(preferences.overlayScale * 100);
  const scales = [...new Set([100, 110, 125, 150, scale])].sort((a, b) => a - b);
  async function save(values: Partial<Omit<LiveControlPreferences, 'mode'>>) {
    setSaving(true);
    await send({ action: 'set-preferences', values });
    setSaving(false);
  }
  return <>
    <div className="settings-title"><div><h3>Listening</h3>
      <p>Preview settings save immediately. {active && 'Stop Live Control to change listening or processing.'}</p>
    </div></div>
    {(error || issue) && <p className="settings-error" role="alert">{error || issue}</p>}
    <div className="settings-group live-settings-rows" aria-busy={saving}>
      <div className="settings-theme-row">
        <div><strong>Listening mode</strong></div>
        <SelectControl label="Listening mode" value={preferences.listening} disabled={saving || Boolean(active)}
          options={[{ value: 'continuous', label: 'Continuous' }, { value: 'push-to-talk', label: 'Push-to-talk' }]}
          onValueChange={(value) => void save({ listening: value === 'continuous' ? value : 'push-to-talk' })} />
      </div>
      {preferences.listening === 'push-to-talk' && <div className="settings-theme-row"><div><strong>Push-to-talk</strong>
        <small>Use Hold to speak in the controller. The global voice hotkey is for Dictation.</small></div></div>}
      <label className="settings-toggle">
        <div><strong id={quickCommands}>Push-to-talk quick commands</strong>
          <small id={`${quickCommands}-hint`}>Show shortcuts during a hold in the sample preview.</small></div>
        <input type="checkbox" role="switch" aria-labelledby={quickCommands} aria-describedby={`${quickCommands}-hint`}
          checked={preferences.pushToTalkQuickCommands} disabled={saving}
          onChange={(event) => void save({ pushToTalkQuickCommands: event.target.checked })} />
        <span aria-hidden="true" />
      </label>
      <div className="settings-theme-row"><div><strong>Speech recognition</strong>
        <small>{source === 'fixture' ? 'Sample phrases only. The microphone stays off.' : 'Select and install English Live in Voice input. Use English or Automatic.'}</small>
      </div><span>{source === 'fixture' ? 'Simulated' : 'English Live'}</span></div>
      <div className="settings-theme-row"><div><strong>Access</strong>
        <small>Requires a trusted local root chat with Full access. Only the sample list can move. Desktop input and screen capture are unavailable.</small>
      </div></div>
    </div>
    <div className="settings-title settings-title--spaced"><h3>Models and privacy</h3></div>
    <div className="settings-group live-settings-rows">
      <div className="settings-theme-row"><div><strong>Processing</strong>
        <small>This preview runs locally in both modes. No agent or remote provider is connected to Live Control.</small></div>
        <SelectControl label="Processing" value={preferences.processing} disabled={saving || Boolean(active)}
          options={[{ value: 'hybrid', label: 'Hybrid' }, { value: 'local-only', label: 'Local only' }]}
          onValueChange={(value) => void save({ processing: value === 'hybrid' ? value : 'local-only' })} />
      </div>
      <div className="settings-theme-row"><div><strong>Spoken feedback</strong></div><span>Off · No speech engine</span></div>
      <details>
        <summary><strong>Overlay</strong><ChevronRight size={16} /></summary>
        <label className="settings-toggle">
          <div><strong>Remember last position</strong></div>
          <input type="checkbox" checked={preferences.rememberPosition} disabled={saving}
            onChange={(event) => void save({ rememberPosition: event.target.checked })} />
          <span aria-hidden="true" />
        </label>
        <div className="settings-theme-row"><div><strong>Scale</strong></div>
          <SelectControl label="Overlay scale" value={String(scale)} disabled={saving}
            options={scales.map((value) => ({ value: String(value), label: `${value}%` }))}
            onValueChange={(value) => void save({ overlayScale: Number(value) / 100 })} />
        </div>
        <button className="settings-inline-action" type="button" disabled={saving || !preferences.position}
          onClick={() => void save({ position: null })}><RotateCcw size={14} /> Reset overlay position</button>
      </details>
    </div>
  </>;
}

interface Props {
  children: (preview: boolean) => ReactNode;
  onTabChange: () => void;
}

export function VoiceSettings({ children, onTabChange }: Props) {
  const preview = useLiveControl();
  const session = preview?.state.session;
  return <div className="settings-panel" role="tabpanel" id="settings-panel-voice" aria-labelledby="settings-tab-voice">
    {preview ? <Tabs.Root defaultValue="Voice input" onValueChange={onTabChange}>
      <Tabs.List className="live-voice-tabs" aria-label="Voice settings">
        {['Voice input', 'Live Control', 'Vision', 'Speech output'].map((tab) => <Tabs.Trigger key={tab} value={tab}>{tab}</Tabs.Trigger>)}
      </Tabs.List>
      {session && session.phase !== 'stopped' && <button className="settings-inline-action" type="button"
        onClick={() => void preview.send({ action: 'stop', id: session.id })}>Stop Live Control</button>}
      <Tabs.Content value="Voice input">{children(true)}</Tabs.Content>
      <Tabs.Content value="Live Control"><PreviewPreferences preview={preview} /></Tabs.Content>
      <Tabs.Content value="Vision"><Candidates /></Tabs.Content>
      <Tabs.Content value="Speech output"><Candidates speech /></Tabs.Content>
    </Tabs.Root> : children(false)}
  </div>;
}
