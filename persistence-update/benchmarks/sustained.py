"""Summarize a sustained.sh trace without retaining local paths or user content."""

import bisect
import collections
import json
import re
import sys
from pathlib import Path

from disk.write_summary import writes


def summarize(base):
    lines = base.with_suffix('.log').read_text().splitlines()
    if not any(re.search(r'\b1 passed\b', line) for line in lines):
        raise ValueError('The complete test including reopen must pass')
    samples = [json.loads(line[12:]) for line in lines if line.startswith('LONG_SAMPLE ')]
    data, = [json.loads(line[10:]) for line in lines if line.startswith('LONG_DATA ')]
    begin = data['before']
    end = data['after']
    if any(sample.get('err') for sample in [begin, *samples, end]):
        raise ValueError('Heap sampling failed')
    totals = collections.defaultdict(lambda: dict(bytes=0, writes=0, syncs=0))
    cutoffs = [sample['at'] for sample in samples]
    intervals = [dict(throughTurn=sample.get('attempt', data['attempts']), elapsedMs=sample['at'] - begin['at'],
                      stateBytes=sample.get('stateBytes', data['stateBytes']), dbBytes=0, totalBytes=0)
                 for sample in [*samples, end]]
    with base.with_suffix('.trace').open() as source:
        for stamp, filename, op, size in writes(source):
            if not begin['at'] <= stamp <= end['at']:
                continue
            match = re.search(r'/fate-persistence-skill-[^/]+/(data|agent/sessions)/(.+)', filename)
            if not match:
                continue
            folder, relative = match.groups()
            if folder == 'agent/sessions':
                group = 'transcript'
            elif relative.startswith('durable/') and relative.endswith('/state.sqlite-wal'):
                group = 'wal'
            elif relative.startswith('durable/') and relative.endswith('/state.sqlite'):
                group = 'database'
            elif relative.startswith('goalmaxxing/'):
                group = 'journal' if relative.endswith('/events.jsonl') else 'snapshotsAndBriefs'
            elif relative.startswith('tasks/'):
                group = 'taskSnapshots'
            elif relative.startswith('usage/'):
                group = 'usage'
            elif relative.startswith('recovery-slot-'):
                group = 'recovery'
            elif relative.startswith('lifecycle/'):
                group = 'lifecycle'
            else:
                group = 'other'
            if 'write' in op:
                interval = intervals[bisect.bisect_left(cutoffs, stamp)]
                interval['totalBytes'] += size
                if group in ('database', 'wal'):
                    interval['dbBytes'] += size
                totals[group]['bytes'] += size
                totals[group]['writes'] += 1
            elif 'sync' in op:
                totals[group]['syncs'] += 1
    required = 'wal' if data['backend'] == 'native-durable' else 'snapshotsAndBriefs'
    if not totals[required]['writes'] or not totals['transcript']['writes']:
        raise ValueError('Missing state or transcript writes in the trace')
    transport = [json.loads(line[15:]) for line in lines if line.startswith('LONG_TRANSPORT ')]
    clock = [json.loads(line[11:]) for line in lines if line.startswith('LONG_CLOCK ')]
    retries = [int(line.split()[-1]) for line in lines if line.startswith('MEMORY_SAMPLE_RETRY ')]
    if clock:
        if len(clock) != 1 or clock[0]['afterRestartMs'] != clock[0]['atRestMs']:
            raise ValueError('Activity time changed on restart')
        for sample, interval in zip(samples, intervals):
            duration = re.fullmatch(r'PT([0-9]+)S', sample['active'])
            if not duration:
                raise ValueError('Expected an Activity clock reading')
            interval['activeSeconds'] = int(duration[1])
        intervals[-1]['activeSeconds'] = clock[0]['atRestMs'] // 1000
    migration = [json.loads(line[15:]) for line in lines if line.startswith('LONG_MIGRATION ')]
    return {
        **({'clock': clock[0]} if clock else {}),
        **({'memorySamplesRetried': retries} if retries else {}),
        'backend': data['backend'], **({'migration': migration[0]} if migration else {}),
        'turns': data['attempts'], 'requests': data['providerRequests'],
        'revision': data['revision'],
        'measuredMs': end['at'] - begin['at'],
        'mainHeapBytesAfterGC': [
            {'turn': row.get('attempt', data['attempts'] if row is end else 0), 'bytes': row['heapUsed']}
            for row in [begin, *samples, end] if row['gc']
        ],
        'intervals': intervals,
        'observer': 'events' if transport else 'poll',
        **({'liveEvents': transport[0]} if transport else {}),
        'mainProcessIO': {k: end[k] - begin[k] for k in ('wchar', 'write_bytes', 'cancelled_write_bytes')},
        'files': dict(sorted(totals.items())),
        'trackedBytes': sum(item['bytes'] for item in totals.values()),
    }


if __name__ == '__main__':
    print(json.dumps(summarize(Path(sys.argv[1])), indent=2))
