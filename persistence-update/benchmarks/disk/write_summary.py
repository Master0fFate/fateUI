#!/usr/bin/env python3
"""Read the adjacent .log and .trace from a single Linux write probe."""
import collections
import json
import re
import sys
from pathlib import Path


def writes(source):
    pending = {}
    for line in source:
        match = re.match(r'^(\d+)\s+([0-9.]+)\s+(.*)', line)
        if not match:
            continue
        tid, stamp, body = match.groups()
        if body.endswith('<unfinished ...>'):
            pending[tid] = (stamp, body.removesuffix('<unfinished ...>'))
            continue
        if body.startswith('<... ') and ' resumed>' in body:
            stamp, start = pending.pop(tid)
            body = start + body.split(' resumed>', 1)[1]
        match = re.match(r'^(writev?|pwrite64|pwritev2?|ftruncate|fdatasync|fsync)\(\d+<(/[^>]+)>.*\)\s+=\s+(\d+)', body)
        if match:
            kind, name, result = match.groups()
            yield float(stamp) * 1000, name, kind, int(result)


def read_run(stem):
    records = [json.loads(s) for s in Path(stem + '.log').read_text().splitlines() if s.startswith('{"ms"')]
    setup = records[0]
    web = setup['scenario'].startswith('web-')
    root = setup['root'] + ('/.pi/fate-server/smoke/' if web else '/')
    marks = {r['phase']: r for r in records if 'phase' in r}
    seconds = setup['seconds']
    assert 'end' in marks and not next(r for r in records if 'errors' in r)['errors']
    idle = 'idle-0' in marks
    start, end = (marks['idle-0'], marks[f'idle-{seconds}']) if idle else (marks['start'], marks['end'])
    out = {k:setup[k] for k in ('backend','scenario','seconds')}
    out['durationMs'] = end['ms'] - start['ms']
    out['procWriteBytes'] = end['storage'] - start['storage']
    out['procCancelledWriteBytes'] = end['cancelled'] - start['cancelled']
    if idle:
        out['activeStorageSamples'] = [i for i in range(1,seconds+1) if marks[f'idle-{i}']['storage'] != marks[f'idle-{i-1}']['storage']]
    groups = collections.defaultdict(collections.Counter)
    output = []
    browser_bytes = 0
    timeline = []
    written_at = set()
    with Path(stem + '.trace').open() as source:
        for ms, path, op, size in writes(source):
            if not start['ms'] <= ms < end['ms']:
                continue
            if web and '/playwright_chromiumdev_profile-' in path and 'write' in op:
                browser_bytes += size
            if not path.startswith(root):
                continue
            path = path[len(root):]
            path = re.sub(r'\.org\.chromium\.Chromium\.[A-Za-z0-9]+', 'Chromium-temp', path)
            group = path.split('/')[0]
            if path.startswith('pi-bash-'):
                group = 'pi-bash'
            if path.startswith(('data/', 'profile/', 'agent/', 'pi/')):
                group = '/'.join(path.split('/')[:2])
            if 'write' in op:
                groups[group]['bytes'] += size
                groups[group]['writes'] += 1
                timeline.append((ms, group, size))
                written_at.add(int((ms - start['ms']) / 1000))
                if group == 'pi-bash':
                    output.append((ms, size))
            else:
                groups[group][op] += 1
    out['fileGroups'] = dict(sorted(groups.items()))
    out['fileWriteSeconds'] = sorted(written_at)
    if web:
        out['browserProfileBytes'] = browser_bytes
    if not idle:
        burst = next(r['size'] for r in records if 'size' in r)
        out['initialBytes'] = burst * 1024
        out['generatedBytes'] = out['initialBytes'] + seconds * 8
    if setup['scenario'] == 'web-chat':
        # The host accepts an actual streamed reply. Verify the saved message,
        # without retaining any prompt, transcript or raw trace in the result.
        transcripts = list((Path(root) / 'pi/sessions').rglob('*.jsonl'))
        assert len(transcripts) == 1
        with transcripts[0].open() as source:
            messages = [json.loads(line).get('message', {}) for line in source]
        reply, = [m for m in messages if m.get('role') == 'assistant']
        text = ''.join(c.get('text', '') for c in reply['content'])
        assert text == 'x' * out['initialBytes'] + ''.join(f'tick{i:03}\n' for i in range(1, seconds + 1))
        out['savedReplyBytes'] = len(text.encode())
        during = collections.Counter()
        for ms, group, size in timeline:
            if marks['tick-1']['ms'] - 500 <= ms <= marks[f'tick-{seconds}']['ms'] + 500:
                during[group] += size
        out['bytesDuringTicks'] = dict(sorted(during.items()))
    if output:
        first = output[0][0]
        out['outputWrites'] = len(output)
        result = next(r for r in records if 'files' in r)
        out['partial'] = result.get('partial', False)
        assert sum(result['files']) == groups['pi-bash']['bytes']
        if out['partial']:
            assert groups['pi-bash']['bytes'] <= 16 * 1024 * 1024
        else:
            assert groups['pi-bash']['bytes'] == out['generatedBytes']
            ticks = output[-seconds:]
            out['lastWrites'] = [[round(ms - first), size] for ms, size in ticks]
            assert all(size == 8 for _, size in ticks)
            # Window excludes both initial command and final tool receipt.
            during = collections.Counter()
            for ms, group, size in timeline:
                if ticks[0][0] - 500 <= ms <= ticks[-1][0] + 500:
                    during[group] += size
            out['bytesDuringTicks'] = dict(sorted(during.items()))
    if setup['backend'] == 'native-durable':
        with (Path(root)/'data/durable/v1/state.sqlite').open('rb') as db:
            header = db.read(100)
        assert header[:16] == b'SQLite format 3\x00'
        out['pageSize'] = int.from_bytes(header[16:18],'big')
        out['wal'] = header[18:20] == b'\x02\x02'
    return out


if __name__ == '__main__':
    print(json.dumps({Path(stem).name:read_run(stem) for stem in sys.argv[1:]}, indent=2))
