# -*- coding: utf-8 -*-
"""i18n 品牌词替换：只动 defaultMessage 值，不动 key/id。

规则（word-boundary + 负向断言）：
- Goose / goose 独立词 → Crane（zh 系 → Crane）
- 排除：goosehints（功能文件名约定）、/home/goose/workspace（引擎容器路径）、
  goose://（已另行替换为 crane://）、goose.exe / goose- 前缀引用
"""
import json
import os
import re
import sys

CAP = re.compile(r'(?<![A-Za-z])Goose(?![A-Za-z])')
LOW = re.compile(r'(?<![A-Za-z/.])goose(?![A-Za-z./-])')

BRAND_ZH = {'zh-CN', 'zh-TW'}


def brand_for(name):
    return 'Crane' if name in BRAND_ZH else 'Crane'


def replace_value(text, brand):
    text = CAP.sub(brand, text)
    text = LOW.sub(brand, text)
    return text


def main():
    base = os.path.join(os.path.dirname(__file__),
                        '..', '..', 'apps', 'desktop', 'src', 'i18n', 'messages')
    base = os.path.abspath(base)
    total = 0
    for fn in sorted(os.listdir(base)):
        if not fn.endswith('.json'):
            continue
        locale = fn[:-5]
        path = os.path.join(base, fn)
        with open(path, encoding='utf-8') as f:
            data = json.load(f)
        brand = brand_for(locale)
        changed = 0

        def walk(node):
            nonlocal changed
            if isinstance(node, dict):
                for k, v in node.items():
                    if k == 'defaultMessage' and isinstance(v, str):
                        new = replace_value(v, brand)
                        if new != v:
                            node[k] = new
                            changed += 1
                    elif isinstance(v, (dict, list)):
                        walk(v)
            elif isinstance(node, list):
                for item in node:
                    walk(item)

        walk(data)
        if changed:
            with open(path, 'w', encoding='utf-8', newline='\n') as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write('\n')
        print(f'{locale}: {changed} values updated')
        total += changed
    print(f'total: {total}')


if __name__ == '__main__':
    sys.exit(main())
