"""Ticks every box of a stage in docs/PLAN.md and adds its lines to the Log: python tools/tick.py <stage> <next stage> <file with the text>"""
import re, sys
p = 'docs/PLAN.md'; s = open(p, encoding='utf8').read(); n = int(sys.argv[1])
a = s.index(f'## Stage {n}:'); m = re.search(r'\n## (Stage|Later)', s[a + 5:]); b = a + 5 + m.start()
s = s[:a] + s[a:b].replace('- [ ]', '- [x]') + s[b:]
s = re.sub(r'\*\*being built\*\* \(stage \d+\)', f'**being built** (stage {sys.argv[2]})', s)
s = s.replace('\n## The goal command', '\n' + open(sys.argv[3], encoding='utf8').read().strip() + '\n\n## The goal command')
open(p, 'w', encoding='utf8', newline='\n').write(s)
