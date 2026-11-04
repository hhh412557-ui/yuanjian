#!/usr/bin/env python3
"""Versioned API/Web releases on the existing Yuanjian Compose host (Python stdlib only).

prepare --id ID --commit SHA --image TAG: mandatory backup before every update.
deploy --id ID: migrate, replace API/Web, verify identity; roll back on failure.
rollback --id ID: restore that release's previous API/Web images, keeping current data.
Never restores a database automatically, prunes images, seeds data, or changes worker/Caddy.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import time
import urllib.request

ROOT = Path('/opt/yuanjian')
RELEASES = ROOT / 'releases'
ROLES = ('api', 'web', 'worker')


def run(args, **kw):
    return subprocess.run(args, check=True, **kw)


def capture(args, **kw):
    return subprocess.check_output(args, **kw)


def inspect(name):
    return json.loads(capture(['docker', 'inspect', name]))[0]


def write_json(path, data):
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    os.chmod(tmp, 0o600)
    tmp.replace(path)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def archive_logs(folder, phase):
    checksums = {}
    for role in ('api', 'web'):
        file = folder / f'{role}-{phase}.log'
        with file.open('wb') as stream:
            run(['docker', 'logs', '--timestamps', 'yxzc-'+role+'-1'], stdout=stream, stderr=subprocess.STDOUT)
        os.chmod(file, 0o600)
        checksums[file.name] = digest(file)
    return checksums


def db_args():
    env = dict(x.split('=', 1) for x in inspect('yxzc-db-1')['Config']['Env'])
    return ['-U', env['POSTGRES_USER'], '-d', env['POSTGRES_DB']]


def profiles():
    query = "select json_build_object('count',count(*),'active',count(*) filter(where revoked_at is null),'digest',md5(string_agg(id||':'||token_hash||':'||coalesce(revoked_at::text,''),',' order by id))) from mcp_profiles;"
    return json.loads(capture(['docker', 'exec', '-i', 'yxzc-db-1', 'psql', '-XAt', '-v', 'ON_ERROR_STOP=1', *db_args()], input=query.encode()))


def override(images):
    # !reset prevents an accidental compose --build from replacing retained image tags.
    lines = ['services:']
    for role, image in {**images, 'setup': images['api']}.items():
        lines += [f'  {role}:', f'    image: {image}', '    build: !reset null']
        if role == 'setup':
            lines += ['    command: ["node", "scripts/migrate.ts"]']
    return '\n'.join(lines) + '\n'


def compose(*args):
    return ['docker', 'compose', '--project-directory', str(ROOT), '-f', str(ROOT/'docker-compose.yml'), '-f', str(ROOT/'docker-compose.override.yml'), *args]


def health(commit=None):
    last = None
    for _ in range(40):
        try:
            # The Web proxy and API must both answer; health alone is not business acceptance.
            for port in (3001, 3100):
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/health', timeout=4) as response:
                    last = json.load(response)
                if not last.get('ok') or (commit and last.get('commit') != commit[:7]):
                    raise RuntimeError('release identity or health mismatch')
            return last
        except Exception:
            time.sleep(2)
    raise RuntimeError('API/Web health or release identity failed')


def restore(folder, manifest):
    # These tags refer to each role's actual previous image, even if it formerly said latest.
    for role in ('api', 'web'):
        allowed = {manifest['previous_ids'][role], manifest['previous_tag_ids'][role]}
        if manifest.get('image_id'):
            allowed.add(manifest['image_id'])
        if inspect('yxzc-'+role+'-1')['Image'] not in allowed:
            raise RuntimeError('Another release is running; roll back later releases first')
        if inspect(manifest['previous'][role])['Id'] != manifest['previous_tag_ids'][role]:
            raise RuntimeError('Previous image tag no longer matches backup manifest')
    (ROOT/'docker-compose.override.yml').write_text((folder/'previous.compose.yml').read_text())
    run(compose('up', '-d', '--no-deps', '--no-build', 'api', 'web'))
    health()
    for role in ('api', 'web'):
        if inspect('yxzc-'+role+'-1')['Image'] != manifest['previous_tag_ids'][role]:
            raise RuntimeError('Rollback image mismatch')
    manifest['status'] = 'rolled-back'
    write_json(folder/'manifest.json', manifest)
    print('ROLLBACK_VERIFIED: API/Web restored; database and newly written records retained', flush=True)


def prepare(args, folder):
    if folder.exists():
        raise RuntimeError('Release ID already exists; never overwrite a backup')
    folder.mkdir(parents=True, mode=0o700)
    snapshots = {role: inspect('yxzc-'+role+'-1') for role in ROLES}
    if not all(c['State']['Running'] for c in snapshots.values()):
        raise RuntimeError('An existing application role is not running')
    health()
    manifest = {'id': args.id, 'commit': args.commit, 'image': args.image, 'status': 'preparing',
                'previous': {}, 'previous_ids': {}, 'previous_tag_ids': {}, 'recovered_images': [], 'created_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}
    write_json(folder/'containers.private.json', snapshots)
    for role, container in snapshots.items():
        tag = f'yuanjian-app:before-{args.id}-{role}'
        available = subprocess.run(['docker','image','inspect',container['Image']],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL).returncode == 0
        if available:
            run(['docker', 'tag', container['Image'], tag])
        else:
            # Missing parent content also breaks docker commit. Export the live root filesystem;
            # the existing Compose environment reinstates runtime credentials on recovery.
            exported = folder/(role+'-rootfs.tar')
            run(['docker','export','-o',str(exported),'yxzc-'+role+'-1'])
            cfg = container['Config']
            changes = ['--change','WORKDIR '+(cfg.get('WorkingDir') or '/app')]
            if cfg.get('User'): changes += ['--change','USER '+cfg['User']]
            if cfg.get('Cmd'): changes += ['--change','CMD '+json.dumps(cfg['Cmd'])]
            if cfg.get('Entrypoint'): changes += ['--change','ENTRYPOINT '+json.dumps(cfg['Entrypoint'])]
            changes += ['--change','ENV NODE_ENV=production']
            run(['docker','import',*changes,str(exported),tag],stdout=subprocess.DEVNULL)
            manifest['recovered_images'].append(role)
        manifest['previous'][role] = tag
        manifest['previous_ids'][role] = container['Image']
        manifest['previous_tag_ids'][role] = inspect(tag)['Id']
    (folder/'previous.compose.yml').write_text(override(manifest['previous']))
    for name in ('.env', 'docker-compose.yml', 'docker-compose.override.yml', 'deploy/Caddyfile'):
        source = ROOT/name
        if source.exists():
            destination = folder/'config'/name
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
            os.chmod(destination, 0o600)
    manifest['profiles_before'] = profiles()
    write_json(folder/'manifest.json', manifest)
    print('Backing up PostgreSQL, data volume and previous images...', flush=True)
    with (folder/'database.dump').open('wb') as f:
        run(['docker', 'exec', 'yxzc-db-1', 'pg_dump', '-Fc', *db_args()], stdout=f)
    with (folder/'database.dump').open('rb') as f:
        run(['docker', 'exec', '-i', 'yxzc-db-1', 'pg_restore', '--list'], stdin=f, stdout=subprocess.DEVNULL)
    with (folder/'data.tar.gz').open('wb') as f:
        run(['docker', 'exec', 'yxzc-api-1', 'tar', '-czf', '-', '-C', '/data', '.'], stdout=f)
    with (folder/'previous-images.tar').open('wb') as f:
        run(['docker', 'image', 'save', *manifest['previous'].values()], stdout=f)
    manifest['checksums'] = {name: digest(folder/name) for name in ('database.dump','data.tar.gz','previous-images.tar')}
    manifest['checksums'].update(archive_logs(folder, 'before-update'))
    manifest['status'] = 'prepared'
    write_json(folder/'manifest.json', manifest)
    print('BACKUP_READY '+str(folder), flush=True)


def deploy(args, folder, manifest):
    if manifest['status'] != 'prepared':
        raise RuntimeError('Prepare a new, complete backup before deployment')
    for name, expected in manifest['checksums'].items():
        if digest(folder/name) != expected:
            raise RuntimeError('Backup checksum failed: '+name)
    image = inspect(manifest['image'])
    info = json.loads(capture(['docker','run','--rm','--network','none',manifest['image'],'cat','/app/BUILD_INFO.json']))
    if info.get('commit') != manifest['commit'] or info.get('dirty') is not False:
        raise RuntimeError('Image must be built from the specified clean Git commit')
    for role, expected in manifest['previous_ids'].items():
        if inspect('yxzc-'+role+'-1')['Image'] != expected:
            raise RuntimeError('Live image changed since backup: '+role)
    acceptance = json.loads((folder/'acceptance.json').read_text())
    if acceptance.get('image_id') != image['Id'] or acceptance.get('critical_passed') is not True:
        raise RuntimeError('This exact image has not passed staged business acceptance')
    manifest['profiles_at_switch'] = profiles()
    manifest['image_id'] = image['Id']
    write_json(folder/'manifest.json', manifest)
    # Keep the running environment (including credentials) on the server; never print it.
    api = inspect('yxzc-api-1')
    envfile = folder/'migration.private.env'
    envfile.write_text('\n'.join(api['Config']['Env'])+'\n')
    os.chmod(envfile, 0o600)
    network = next(iter(api['NetworkSettings']['Networks']))
    try:
        with (folder/'migration.log').open('w') as log:
            run(['docker','run','--rm','--network',network,'--env-file',str(envfile),manifest['image'],'node','scripts/migrate.ts'],stdout=log,stderr=subprocess.STDOUT)
        manifest['checksums'].update(archive_logs(folder, 'before-switch'))
        images = {**manifest['previous'], 'api': manifest['image'], 'web': manifest['image']}
        (ROOT/'docker-compose.override.yml').write_text(override(images))
        run(compose('config','--quiet'))
        manifest['status'] = 'switching'
        write_json(folder/'manifest.json', manifest)
        run(compose('up','-d','--no-deps','--no-build','api','web'))
        manifest['health'] = health(manifest['commit'])
        for role in ('api','web'):
            if inspect('yxzc-'+role+'-1')['Image'] != image['Id']:
                raise RuntimeError('Deployed image mismatch')
        if inspect('yxzc-worker-1')['Image'] != manifest['previous_ids']['worker']:
            raise RuntimeError('Worker unexpectedly changed')
        manifest['profiles_after'] = profiles()
        manifest['status'] = 'deployed'
        manifest['image_id'] = image['Id']
        write_json(folder/'manifest.json', manifest)
        print('DEPLOYED '+args.id+' '+manifest['commit'], flush=True)
    except BaseException:
        restore(folder,manifest)
        raise
    finally:
        envfile.unlink(missing_ok=True)


def main():
    global ROOT, RELEASES
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=['prepare','deploy','rollback'])
    parser.add_argument('--root',default=str(ROOT))
    parser.add_argument('--id',required=True)
    parser.add_argument('--commit')
    parser.add_argument('--image')
    args = parser.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]{0,70}',args.id):
        parser.error('Invalid release ID')
    if args.action == 'prepare' and (not re.fullmatch(r'[a-f0-9]{40}',args.commit or '') or not re.fullmatch(r'yuanjian-app:[a-zA-Z0-9_.-]+',args.image or '') or args.image.endswith(':latest')):
        parser.error('prepare needs full Git commit and immutable yuanjian-app image tag')
    ROOT=Path(args.root).resolve(); RELEASES=ROOT/'releases'
    os.umask(0o077)
    RELEASES.mkdir(exist_ok=True,mode=0o700)
    with (RELEASES/'.lock').open('w') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        folder=RELEASES/args.id
        if args.action=='prepare': prepare(args,folder)
        else:
            manifest=json.loads((folder/'manifest.json').read_text())
            if args.action=='deploy': deploy(args,folder,manifest)
            else: restore(folder,manifest)


if __name__=='__main__':
    main()
