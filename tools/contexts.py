from collections import Counter, defaultdict
from pathlib import Path
import json
import sys
import unicodedata

import regex

DATA = Path(__file__).resolve().parents[1] / 'tylph/data'
TOKEN = regex.compile(r"\p{L}[\p{L}\p{M}’'-]{0,39}")
LOCALES = {'sv': 'sv-SE', 'nb': 'nb-NO'}


def contexts(path, language):
    words = Counter()
    bi, tri = Counter(), Counter()
    with path.open(encoding='utf-8') as corpus:
        for line in corpus:
            if language == 'tr':
                line = line.replace('I', 'ı').replace('İ', 'i')
            previous = []
            for token in unicodedata.normalize('NFC', line.lower()).split():
                word = token.strip('«»"“”.,?!:;،؟।()…')
                if not TOKEN.fullmatch(word):
                    previous.clear()
                    continue
                words[word] += 1
                if previous:
                    bi[previous[-1], word] += 1
                if len(previous) >= 2:
                    tri[' '.join(previous[-2:]), word] += 1
                previous.append(word)
                if token != word:
                    previous.clear()
    return words, bi, tri


def frequent(counts, vocabulary, limit):
    table = defaultdict(list)
    for (context, word), count in counts.most_common():
        if count < 3:
            break
        if word not in vocabulary or not all(w in vocabulary for w in context.split()):
            continue
        if context not in table and len(table) >= limit:
            continue
        if len(table[context]) < 3:
            table[context].append(word)
    return table


def write_model(path, model):
    def encode(item):
        return json.dumps(item, ensure_ascii=False)

    words = model['words']
    rows = [', '.join(map(encode, words[i:i + 10])) for i in range(0, len(words), 10)]
    sections = ['  "words": [\n    ' + ',\n    '.join(rows) + '\n  ]']
    for name in ('bi', 'tri', 'phrases', 'typos'):
        entries = [f'    {encode(k)}: {encode(v)}' for k, v in model[name].items()]
        body = '{\n' + ',\n'.join(entries) + '\n  }' if entries else '{}'
        sections.append(f'  "{name}": {body}')
    path.write_text('{\n' + ',\n'.join(sections) + '\n}\n', encoding='utf-8')


def build(root):
    for code, curated in json.loads(Path(__file__).with_name('contexts.json').read_text()).items():
        path = DATA / f'{code}.json'
        model = json.loads(path.read_text())
        corpus = root / LOCALES.get(code, code) / 'sentence-collector.txt'
        words, bi, tri = contexts(corpus, code)
        if code == 'hi':
            model['words'] = [w for w, n in words.most_common() if len(w) > 1 and n >= 2][:5000]
        vocabulary = set(model['words']) | {w for w in words if len(w) == 1 and words[w] >= 10}
        model['bi'] = dict(frequent(bi, vocabulary, 500)) | curated['bi']
        model['tri'] = dict(frequent(tri, vocabulary, 350)) | curated['tri']
        model['phrases'] = curated['phrases']
        write_model(path, model)
        print(code, len(model['words']), len(model['bi']), len(model['tri']))


if __name__ == '__main__':
    build(Path(sys.argv[1]))
