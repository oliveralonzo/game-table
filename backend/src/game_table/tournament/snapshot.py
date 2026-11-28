"""JSON-only snapshot codec. Only explicitly registered domain values can be restored."""
from collections import Counter
from dataclasses import fields, is_dataclass
from game_table.tournament.competition import Competition, TournamentQueue, Assignment, Result
from game_table.tournament.rules import TournamentRules

TYPES = {cls.__name__: cls for cls in (Competition, TournamentQueue, Assignment, Result, TournamentRules)}

def encode(value):
    if is_dataclass(value):
        return {'type': type(value).__name__, 'fields': {f.name: encode(getattr(value, f.name)) for f in fields(value)}}
    if isinstance(value, dict):
        return {'type': 'counter' if isinstance(value, Counter) else 'map', 'items': [[encode(k), encode(v)] for k, v in value.items()]}
    if isinstance(value, (tuple, set, frozenset)):
        return {'type': type(value).__name__, 'items': [encode(v) for v in value]}
    if isinstance(value, list): return [encode(v) for v in value]
    if value is None or type(value) in (str, int, float, bool): return value
    raise ValueError('Unsupported tournament state value.')

def decode(value):
    if isinstance(value, list): return [decode(v) for v in value]
    if not isinstance(value, dict): return value
    kind = value['type']
    if kind in TYPES: return TYPES[kind](**{k: decode(v) for k, v in value['fields'].items()})
    if kind in ('map', 'counter'):
        result = {decode(k): decode(v) for k, v in value['items']}
        return Counter(result) if kind == 'counter' else result
    if kind in ('tuple', 'set', 'frozenset'):
        return {'tuple': tuple, 'set': set, 'frozenset': frozenset}[kind](decode(v) for v in value['items'])
    raise ValueError('Unknown tournament snapshot value.')
