import csv
import sys
from pathlib import Path
import matplotlib.pyplot as plt

source = Path(sys.argv[1])
with source.open(newline='', encoding='utf-8') as f:
    rows = list(csv.DictReader(f))
passed = [r for r in rows if r['status'] == 'PASS']
if not passed:
    raise SystemExit('No successful deliveries to plot')
directions = sorted({r.get('direction', 'chainA->chainB') for r in passed})
fig, ax = plt.subplots(figsize=(9, 4.5))
all_latencies = []
for direction in directions:
    selected = [r for r in passed if r.get('direction', 'chainA->chainB') == direction]
    x = list(range(1, len(selected) + 1))
    y = [float(r['latency_ms']) for r in selected]
    all_latencies.extend(y)
    ax.plot(x, y, marker='o', label=direction)
ax.axhline(sum(all_latencies)/len(all_latencies), linestyle='--', label='Overall mean')
ax.set(xlabel='Message number per direction', ylabel='Latency (ms)', title=f'Bidirectional cross-chain latency ({len(passed)}/{len(rows)} delivered)')
ax.grid(alpha=.25)
ax.legend()
fig.tight_layout()
output = source.with_suffix('.png')
fig.savefig(output, dpi=180)
print(output)
