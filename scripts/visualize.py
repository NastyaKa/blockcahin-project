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
x = [int(r['message']) for r in passed]
y = [float(r['latency_ms']) for r in passed]
fig, ax = plt.subplots(figsize=(9, 4.5))
ax.plot(x, y, marker='o', label='Observed latency')
ax.axhline(sum(y)/len(y), linestyle='--', label='Mean')
ax.set(xlabel='Message number', ylabel='Latency (ms)', title=f'Cross-chain latency ({len(passed)}/{len(rows)} delivered)')
ax.grid(alpha=.25)
ax.legend()
fig.tight_layout()
output = source.with_suffix('.png')
fig.savefig(output, dpi=180)
print(output)
