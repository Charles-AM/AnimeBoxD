#!/usr/bin/env python3
"""Extract only AnimeBoxD migration fields from a Supabase logical backup."""
import argparse
import collections
import gzip
import json
import os
import re

TABLES = {
    'auth.users', 'auth.identities', 'public.profiles', 'public.user_app_data',
    'public.user_reports', 'public.activity_events', 'public.page_views',
    'public.favorite_picks', 'public.admin_notifications',
}
JSON_FIELDS = {'raw_user_meta_data', 'identity_data', 'data', 'metadata'}
BOOL_FIELDS = {'email_confirmed', 'is_public', 'is_admin', 'is_read'}
ESCAPES = {'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t', 'v': '\v', '\\': '\\'}


def decode(value):
    if value == r'\N':
        return None
    def unescape(match):
        part = match.group(1)
        if part.startswith('x') and len(part) > 1:
            return chr(int(part[1:], 16))
        if part[0] in '01234567':
            return chr(int(part, 8))
        return ESCAPES.get(part, part)
    return re.sub(r'\\(x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)', unescape, value)


def extract(path):
    rows = collections.defaultdict(list)
    table, columns = None, []
    with gzip.open(path, 'rt', encoding='utf-8', newline='') as source:
        for line in source:
            line = line.rstrip('\r\n')
            if table:
                if line == r'\.':
                    table = None
                elif table in TABLES:
                    values = line.split('\t')
                    if len(values) != len(columns):
                        raise ValueError('Unexpected COPY field count for ' + table)
                    row = dict(zip(columns, map(decode, values)))
                    for key in JSON_FIELDS & row.keys():
                        if row[key] is not None:
                            row[key] = json.loads(row[key])
                    for key in BOOL_FIELDS & row.keys():
                        if row[key] is not None:
                            row[key] = row[key] in ('t', 'true')
                    if row.get('mal_id') is not None:
                        row['mal_id'] = int(row['mal_id'])
                    rows[table].append(row)
                continue
            match = re.match(r'^COPY ([\w.]+) \((.*)\) FROM stdin;', line)
            if match:
                table = match.group(1)
                columns = [x.strip().strip('"') for x in match.group(2).split(',')]
    return rows


def convert(rows):
    identities = collections.defaultdict(list)
    for identity in rows['auth.identities']:
        details = identity.get('identity_data') or {}
        identities[identity['user_id']].append({
            'provider': identity.get('provider'),
            'subject': details.get('sub') or identity.get('provider_id'),
        })
    users = []
    for user in rows['auth.users']:
        users.append({
            'id': user['id'], 'email': user.get('email'),
            'password_hash': user.get('encrypted_password'),
            'email_verified': bool(user.get('email_confirmed_at')),
            'created_at': user.get('created_at'),
            'metadata': user.get('raw_user_meta_data') or {},
            'identities': identities[user['id']],
        })
    result = {'version': 1, 'auth_users': users}
    for table in TABLES:
        if table.startswith('public.'):
            result[table.split('.')[1]] = rows[table]
    return result


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('backup')
    parser.add_argument('output', help='New private JSON file outside the repository')
    args = parser.parse_args()
    result = convert(extract(args.backup))
    fd = os.open(args.output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        json.dump(result, output, ensure_ascii=False)
    print('Extracted counts:', {k: len(v) for k, v in result.items() if isinstance(v, list)})
