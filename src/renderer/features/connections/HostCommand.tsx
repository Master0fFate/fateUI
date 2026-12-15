import { SkinGlyph } from '../../skins/SkinProvider';
import * as Popover from '@radix-ui/react-popover';
import { Check, Copy, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import type { ConnectionProfile } from '../../../shared/contracts/connections';
import { writeClipboardText } from '../../lib/clipboard';

export function HostCommand({ name, profile }: { name: string; profile: ConnectionProfile }) {
  const label = `Connection command for ${name}`;
  return <Popover.Root>
    <Popover.Trigger type="button" className="icon-button" aria-label={label} title={label}>
      <SkinGlyph text="cmd"><SquareTerminal size={15} aria-hidden="true" /></SkinGlyph>
    </Popover.Trigger>
    <Popover.Portal>
      <Popover.Content className="context-picker host-command" aria-label="Connection command"
        align="end" side="top" sideOffset={6} collisionPadding={10}>
        <CommandDetails profile={profile} />
      </Popover.Content>
    </Popover.Portal>
  </Popover.Root>;
}

function CommandDetails({ profile }: { profile: ConnectionProfile }) {
  const [result, setResult] = useState<'pending' | 'copied' | 'failed'>();
  // The launcher selects a local profile. Several profiles can share one server.
  const command = `fate connect ${profile.id}`;
  const copy = async () => {
    if (result === 'pending') return;
    setResult('pending');
    try { await writeClipboardText(command); setResult('copied'); }
    catch { setResult('failed'); }
  };
  return <>
    <code>{command}</code>
    <button type="button" className="icon-button" aria-label="Copy connection command" title="Copy connection command"
      aria-busy={result === 'pending'} onClick={() => void copy()}>
      {result === 'copied' ? <SkinGlyph text="ok"><Check size={15} aria-hidden="true" /></SkinGlyph> : <SkinGlyph text="cp"><Copy size={15} aria-hidden="true" /></SkinGlyph>}
    </button>
    {result === 'copied' && <span role="status" className="visually-hidden">Copied</span>}
    {result === 'failed' && <span role="alert">Copy failed. Select the command to copy it manually.</span>}
    <small>Server ID <code>{profile.hostId}</code></small>
  </>;
}
