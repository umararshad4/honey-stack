"""Read-only workflow evaluations of normalized, user-supplied evidence."""
from collections import Counter
from datetime import date, datetime
import re
from urllib.parse import urlsplit

from honey.rsi.text import redact


def _rows(data, name):
    rows = data.get(name)
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError(f'expected a list of {name} records')
    return rows


def _key(value):
    if not isinstance(value, str):
        return ''
    key = ''.join(c for c in value.casefold() if c.isalnum())
    return '' if key in ('na', 'tbc', 'tbd', 'unknown', 'unspecifiedbuyer', 'undisclosedsupplier',
                         'checkemployer', 'undisclosed', 'unspecified', 'none', 'null') else key


def _text(value):
    if not isinstance(value, str) or not value.strip() or len(value) > 500:
        raise ValueError('expected short nonempty text')
    return redact(' '.join(value.split()), 500)


def _day(value):
    if not isinstance(value, str) or date.fromisoformat(value).isoformat() != value:
        raise ValueError('expected YYYY-MM-DD')
    return value


def _link(value):
    if not isinstance(value, str) or len(value) > 500 or redact(value, 500) != value:
        return False
    url = urlsplit(value)
    host = url.hostname or ''
    return (url.scheme == 'https' and not url.query and not url.fragment and url.netloc.lower() == host
            and re.fullmatch(r'(?:[a-z0-9-]+\.)+[a-z]{2,}', host)
            and not host.endswith(('.local', '.internal', '.localhost'))
            and not re.search(r'[\s\\]', value))


def _excluded(value, settings, field):
    key = _key(value)
    return any(_key(name) and _key(name) in key for name in settings.get(field, []))


def _parties(row):
    return {_key(row.get(k)) for k in ('buyer', 'client', 'person')} - {''}


def _lead_gaps(row, settings, today):
    required = ('buyer', 'client', 'country', 'clientCountry', 'kind', 'need', 'route', 'status')
    gaps = [field for field in required if not _key(row.get(field))]
    if row.get('verified') is not True or row.get('checked') != today or not _link(row.get('url')):
        gaps.append('source')
    if not row.get('deadline'):
        gaps.append('deadline')
    if type(row.get('upfront')) is not int:
        gaps.append('upfront')
    eligible = row.get('eligible_from')
    if (row.get('remote') is not True or not isinstance(eligible, list)
            or not _key(settings.get('country')) or _key(settings['country']) not in map(_key, eligible)):
        gaps.append('eligibility')
    proof = row.get('proof')
    if (not isinstance(proof, dict) or proof.get('approved') is not True or proof.get('public') is not True
            or not _link(proof.get('link'))):
        gaps.append('proof')
    return gaps


def _leads(data, settings):
    today, snapshot = _day(data.get('as_of')), _day(data.get('snapshot'))
    if snapshot > today:
        raise ValueError('snapshot date after review')
    records = [(origin, row) for origin in ('existing', 'fresh') for row in _rows(data, origin)]
    held, seen = set(), set()
    for _, row in records:
        if _key(row.get('status')) and _key(row['status']) != 'new':
            held.update(_parties(row))
    countries = set(map(_key, settings.get('excluded_countries', []))) - {''}
    matches, gaps, excluded, kinds = [], Counter(), Counter(), Counter()
    if not records:
        gaps['opportunities'] += 1
    for origin, row in records:
        kind = _key(row.get('kind'))
        if kind not in ('buyer', 'contract', 'tender', 'partner', 'listing', 'resume'):
            kind = 'unknown'
        kinds[kind] += 1
        parties = _parties(row)
        if held & parties:
            excluded['held'] += 1
        elif (any(_excluded(p, settings, 'excluded_companies') for p in parties)
              or countries & {_key(row.get('country')), _key(row.get('clientCountry'))}):
            excluded['policy'] += 1
        elif kind in ('partner', 'listing', 'resume'):
            excluded[kind] += 1
        elif row.get('deadline') and _day(row['deadline']) <= today:
            excluded['closed_or_due_today'] += 1
        elif row.get('remote') is False or row.get('upfront'):
            excluded['office_or_fee'] += 1
        elif kind == 'unknown':
            gaps['kind'] += 1
        elif missing := _lead_gaps(row, settings, today):
            gaps.update(missing)
        elif seen & parties:
            excluded['duplicate'] += 1
        elif len(matches) < 3:
            seen.update(parties)
            matches.append(dict(origin=origin, kind=kind, buyer=_text(row['buyer']), client=_text(row['client']),
                                need=_text(row['need']), deadline=row['deadline'], source=row['url'],
                                route=_text(row['route']), proof=row['proof']['link'],
                                reason='Current buying need, eligible remote location, no upfront fee, public sample',
                                next_action='Prepare a private draft'))
    return dict(as_of=today, snapshot=snapshot, matches=matches, excluded=dict(excluded),
                needs_verification=dict(gaps), categories=dict(kinds))


def _count(value, minimum=0):
    if type(value) is not int or not minimum <= value <= 10**18:
        raise ValueError(f'expected an integer of at least {minimum} within supported range')
    return value


def _currency(value):
    if not isinstance(value, str) or not re.fullmatch('[A-Z]{3}', value):
        raise ValueError('expected a three-letter currency code')
    return value


def _proposal(data):
    currency = _currency(data.get('currency'))
    service, assumptions = _text(data.get('service')), _text(data.get('assumptions'))
    quantity, unit = _count(data.get('quantity'), 1), _count(data.get('unit_cents'), 1)
    extra = _count(data.get('extra_units', 0))
    estimate, cap = quantity * unit, (quantity + extra) * unit

    def price(cents):
        return f'{currency} {cents // 100}.{cents % 100:02d}'

    email = (f'I propose {service} for {quantity} units at {price(unit)} each. '
             f'The estimate is {price(estimate)}, capped at {price(cap)} including up to '
             f'{extra} extra units. This assumes {assumptions}.')
    activity = {k: _count(data[k]) if k in data else None
                for k in ('advertised_cents', 'replies', 'paid_trials', 'received_cents')}
    return dict(service=service, quantity=quantity, unit_cents=unit, extra_units=extra, currency=currency,
                estimate_cents=estimate, cap_cents=cap, assumptions=assumptions, email=email,
                draft_only=True, **activity)


def _profile(data, settings):
    target = data.get('target')
    if not _key(target) or data.get('accounts') != [target]:
        return dict(status='blocked', reason='Confirm exactly one matching account')
    result = dict(status='draft', target=_text(target), omitted={})
    for side in ('before', 'after'):
        view = data.get(side)
        if not isinstance(view, dict):
            raise ValueError('provide both profile views')
        experience = []
        rows = _rows(view, 'experience')
        for row in rows:
            employer = _text(row.get('employer'))
            if _excluded(employer, settings, 'excluded_employers'):
                continue
            start, end = _text(row.get('start')), _text(row.get('end'))
            first = _day(start + '-01')
            if end != 'present' and _day(end + '-01') < first:
                raise ValueError('employment dates out of order')
            experience.append(dict(employer=employer, start=start, end=end))
        result['omitted'][side] = len(rows) - len(experience)
        result[side] = dict(visibility=_text(view.get('visibility')), image=_text(view.get('image')),
                            experience=experience)
    return result


def _finance(data):
    today = _day(data.get('as_of'))
    jurisdiction, currency = _text(data.get('jurisdiction')), _currency(data.get('currency'))
    evidence, gaps = [], []
    required = ('fees', 'tax', 'eligibility', 'access')
    for index, row in enumerate(_rows(data, 'sources'), 1):
        missing = [k for k in required if not _key(row.get(k))]
        if row.get('read') is not True or row.get('primary') is not True or not _link(row.get('url')):
            missing.append('primary source access')
        if row.get('jurisdiction') != jurisdiction or row.get('currency') != currency:
            missing.append('jurisdiction or currency')
        if not row.get('published') or _day(row['published']) > today or row.get('checked') != today:
            missing.append('source date')
        if not row.get('expires') or _day(row['expires']) < today:
            missing.append('validity')
        if missing:
            gaps.append(dict(source=index, missing=missing))
        else:
            facts = {k: _text(row[k]) for k in required}
            evidence.append(dict(url=row['url'], published=row['published'], expires=row['expires'],
                                 rate=_text(row['rate']) if row.get('rate') else None, **facts))
    if not data['sources']:
        gaps.append(dict(missing=['primary source']))
    return dict(as_of=today, jurisdiction=jurisdiction, currency=currency, evidence=evidence, gaps=gaps)


_TOKENS = ('input', 'output', 'cache_write', 'cache_read')


def _time(value):
    stamp = datetime.fromisoformat(_text(value).replace('Z', '+00:00'))
    if stamp.tzinfo is None:
        raise ValueError('include a timezone offset')
    return stamp


def _counts(value):
    if not isinstance(value, dict) or set(value) != set(_TOKENS):
        raise ValueError('supply input, output, cache_write and cache_read separately')
    return {key: _count(value[key]) for key in _TOKENS}


def _aggregate(events, identity, start, end, gaps):
    totals = dict.fromkeys(_TOKENS, 0)
    seen, latest = {}, {}
    duplicates = outside = 0
    for row in sorted(events, key=lambda r: _time(r.get('at'))):
        if not start <= _time(row['at']) < end:
            outside += 1
            continue
        if row.get('unit') != 'tokens' or any(row.get(k) != v for k, v in identity.items()):
            gaps['identity or units'] += 1
            continue
        ident = row.get('id')
        if not isinstance(ident, str) or not ident.strip():
            gaps['message ID'] += 1
            continue
        if ident in seen:
            if seen[ident] != row:
                gaps['conflicting ID'] += 1
            duplicates += 1
            continue
        seen[ident] = row
        counts = _counts(row.get('counts'))
        if 'stream' in row:
            stream = row['stream']
            if not isinstance(stream, str) or not stream.strip():
                raise ValueError('expected a cumulative stream ID')
            prior = latest.get(stream)
            latest[stream] = counts
            if 'baseline' in row:
                if prior is not None or 'reset' in row:
                    raise ValueError('supply inherited balance only on the first event')
                prior = _counts(row['baseline'])
            if row.get('reset') is True:
                prior = dict.fromkeys(_TOKENS, 0)
            if prior is None:
                gaps['baseline'] += 1
                continue
            if any(counts[k] < prior[k] for k in _TOKENS):
                gaps['counter decrease'] += 1
                continue
            counts = {k: counts[k] - prior[k] for k in _TOKENS}
        elif 'baseline' in row or 'reset' in row:
            raise ValueError('cumulative records require a stream ID')
        for key in _TOKENS:
            totals[key] += counts[key]
    if not seen:
        gaps['usage records'] += 1
    return totals, duplicates, outside


def _millionths(value):
    whole, remainder = divmod(abs(value), 1000000)
    return ('-' if value < 0 else '') + f'{whole}.{remainder:06d}'


def _usage(data):
    scope = data.get('scope')
    if not isinstance(scope, dict):
        raise ValueError('supply provider, account, model, dates and currency')
    identity = {k: scope.get(k) for k in ('provider', 'account', 'model')}
    label = {k: _text(value) for k, value in identity.items()}
    start, end = _time(scope.get('start')), _time(scope.get('end'))
    if start >= end:
        raise ValueError('expected a positive usage period')
    currency = _currency(scope.get('currency'))
    gaps = Counter()
    counts, duplicates, outside = _aggregate(_rows(data, 'events'), identity, start, end, gaps)
    label.update(start=start.isoformat(), end=end.isoformat(), currency=currency)
    result = dict(scope=label, tokens=counts, duplicates=duplicates, outside_period=outside,
                  invoice_cents=None, estimate_cents=None, difference_cents=None,
                  quota_percent=None, app_cents=None)
    if 'quota_percent' in data:
        quota = _count(data['quota_percent'])
        if quota > 100:
            raise ValueError('quota percent exceeds 100')
        result['quota_percent'] = quota
    if 'app_cents' in data:
        result['app_cents'] = _count(data['app_cents'])
    invoice = data.get('invoice')
    if (isinstance(invoice, dict) and invoice.get('scope') == scope
            and invoice.get('basis') in ('api', 'subscription')):
        result.update(invoice_cents=_count(invoice.get('cents')), invoice_basis=invoice['basis'])
    else:
        gaps['invoice'] += 1
    if 'rates' in data and not gaps.get('usage records'):
        rates = _counts(data['rates'])
        estimate = sum(rates[k] * counts[k] for k in _TOKENS)
        result['estimate_cents'] = _millionths(estimate)
        if not gaps and result.get('invoice_basis') == 'api':
            result['difference_cents'] = _millionths(result['invoice_cents'] * 1000000 - estimate)
    elif 'rates' not in data:
        gaps['rates'] += 1
    return dict(result, gaps=dict(gaps))


def evaluate(kind, data, settings):
    if not isinstance(data, dict) or not isinstance(settings, dict):
        raise ValueError('expected workflow input and settings objects')
    if kind == 'leads':
        return _leads(data, settings)
    if kind == 'proposal':
        return _proposal(data)
    if kind == 'profile':
        return _profile(data, settings)
    if kind == 'finance':
        return _finance(data)
    if kind == 'usage':
        return _usage(data)
    raise ValueError('unknown workflow')
