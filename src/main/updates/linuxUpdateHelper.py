import fcntl
import hashlib
import json
import os
import re
import selectors
import stat
import subprocess
import sys
import threading
import time
import uuid

journal = None
journal_path = None
safe_to_restore = True
launch_env = {}
launch_args = []
launch_cwd = None


def sync_directory(directory):
    fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_journal():
    temporary = journal_path + '.' + str(uuid.uuid4()) + '.tmp'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as file:
            json.dump(journal, file, separators=(',', ':'))
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, journal_path)
        sync_directory(os.path.dirname(journal_path))
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def remove_journal():
    os.unlink(journal_path)
    for file_path, expected in ((journal['recoveryPath'], journal['recoveryDigest']), (journal['notePath'], journal['noteDigest'])):
        try:
            if digest(file_path) == expected:
                os.unlink(file_path)
        except (OSError, RuntimeError):
            pass
    sync_directory(os.path.dirname(journal_path))


def digest(file_path):
    fd = os.open(file_path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1 or info.st_mode & 0o022:
            raise RuntimeError('Unsafe update file')
        result = hashlib.sha256()
        with os.fdopen(fd, 'rb', closefd=False) as file:
            for block in iter(lambda: file.read(1024 * 1024), b''):
                result.update(block)
        return result.hexdigest()
    finally:
        os.close(fd)


def process_identity(pid):
    try:
        with open('/proc/' + str(pid) + '/stat', encoding='utf-8') as file:
            value = file.read()
        fields = value[value.rfind(')') + 2:].split(' ')
        return None if fields[0] == 'Z' else fields[19]
    except (FileNotFoundError, ProcessLookupError):
        return None


def wait_for_exit(pid, identity):
    if process_identity(pid) != identity:
        return
    try:
        descriptor = os.pidfd_open(pid)
    except ProcessLookupError:
        return
    try:
        if process_identity(pid) != identity:
            return
        selector = selectors.DefaultSelector()
        try:
            selector.register(descriptor, selectors.EVENT_READ)
            selector.select()
        finally:
            selector.close()
    finally:
        os.close(descriptor)


def read_journal(target):
    file_path = target + '.fate-update.json'
    try:
        fd = os.open(file_path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink not in (1, 2) or info.st_mode & 0o077 or info.st_size > 65536:
            raise RuntimeError('Unsafe update journal')
        with os.fdopen(fd, 'r', encoding='utf-8', closefd=False) as file:
            value = json.load(file)
    finally:
        os.close(fd)
    prefix = target + '.update-'
    staged = value.get('staged')
    suffix = staged[len(prefix):] if isinstance(staged, str) and staged.startswith(prefix) else ''
    previous = value.get('previousDigest')
    owner_pid = value.get('ownerPid')
    if (value.get('version') != 1 or value.get('target') != target or value.get('journalPath') != file_path
            or not re.fullmatch(r'[0-9a-f-]{36}', suffix) or value.get('backup') != target + '.backup-' + suffix
            or value.get('recoveryPath') != target + '.fate-recover-' + suffix + '.py'
            or value.get('notePath') != target + '.fate-recover-' + suffix + '.txt'
            or not isinstance(value.get('recoveryDigest'), str) or not re.fullmatch(r'[0-9a-f]{64}', value['recoveryDigest'])
            or not isinstance(value.get('noteDigest'), str) or not re.fullmatch(r'[0-9a-f]{64}', value['noteDigest'])
            or not isinstance(value.get('updateDigest'), str) or not re.fullmatch(r'[0-9a-f]{64}', value['updateDigest'])
            or not isinstance(previous, str) or (previous and not re.fullmatch(r'[0-9a-f]{64}', previous))
            or not isinstance(owner_pid, int) or owner_pid <= 0 or not isinstance(value.get('ownerIdentity'), str)
            or not re.fullmatch(r'\d+', value['ownerIdentity'])
            or value.get('phase') not in ('preparing', 'prepared', 'installing', 'installed', 'unconfirmed', 'recovering', 'failed', 'complete', 'restored')):
        raise RuntimeError('Invalid update journal')
    if info.st_nlink == 2:
        temporary = file_path + '.' + suffix + '.tmp'
        linked = os.lstat(temporary)
        if linked.st_dev != info.st_dev or linked.st_ino != info.st_ino:
            raise RuntimeError('Unsafe update journal link')
    if value['phase'] != 'preparing' and any(not isinstance(value.get(key), str) or not re.fullmatch(r'\d+', value[key])
            for key in ('targetDevice', 'targetInode', 'stagedDevice', 'stagedInode')):
        raise RuntimeError('Invalid update journal')
    return value


def file_snapshot(file_path):
    info = os.lstat(file_path)
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def is_staged_identity(file_path):
    info = os.lstat(file_path)
    return str(info.st_dev) == journal.get('stagedDevice') and str(info.st_ino) == journal.get('stagedInode')


def open_launch_gate(file_path):
    fd = os.open(file_path, os.O_WRONLY | os.O_NOFOLLOW)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_nlink != 1 or info.st_mode & 0o022:
        os.close(fd)
        raise RuntimeError('Unsafe update file')
    return fd


def gate_matches_path(fd, file_path):
    opened = os.fstat(fd)
    current = os.lstat(file_path)
    return opened.st_dev == current.st_dev and opened.st_ino == current.st_ino


def restore():
    current = digest(journal['target'])
    if current == journal['previousDigest']:
        return
    target_gate = open_launch_gate(journal['target'])
    try:
        backup_gate = open_launch_gate(journal['backup'])
        try:
            if (not gate_matches_path(target_gate, journal['target']) or not gate_matches_path(backup_gate, journal['backup'])
                    or digest(journal['target']) != journal['updateDigest'] or not is_staged_identity(journal['target'])
                    or digest(journal['backup']) != journal['previousDigest'] or live_image_processes()):
                raise RuntimeError('The application, its backup or a running process changed; manual recovery is required')
            os.replace(journal['backup'], journal['target'])
            sync_directory(os.path.dirname(journal['target']))
        finally:
            os.close(backup_gate)
    finally:
        os.close(target_gate)


def launch(target, acknowledge):
    env = dict(launch_env)
    env.pop('ELECTRON_RUN_AS_NODE', None)
    env.pop('FATE_UPDATE_ACK_TOKEN', None)
    env.pop('FATE_UPDATE_ACK_FD', None)
    if not acknowledge:
        return subprocess.Popen([target, *launch_args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env, cwd=launch_cwd)
    reader, writer = os.pipe()
    env['FATE_UPDATE_ACK_TOKEN'] = journal['token']
    env['FATE_UPDATE_ACK_FD'] = str(writer)
    try:
        child = subprocess.Popen([target, *launch_args], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True, env=env, cwd=launch_cwd, pass_fds=(writer,))
    except BaseException:
        os.close(reader)
        raise
    finally:
        os.close(writer)
    return child, reader


def await_acknowledgement(child, reader):
    finished_reader, finished_writer = os.pipe()
    selector = selectors.DefaultSelector()
    selector.register(reader, selectors.EVENT_READ)
    selector.register(finished_reader, selectors.EVENT_READ)
    value = b''
    invalid = False
    deadline = time.monotonic() + 120

    def wait_for_child():
        child.wait()
        try:
            os.write(finished_writer, b'1')
        except OSError:
            pass
        finally:
            os.close(finished_writer)

    threading.Thread(target=wait_for_child, daemon=True).start()
    os.set_blocking(reader, False)
    try:
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return 'unconfirmed'
            events = selector.select(remaining)
            exited = any(key.fd == finished_reader for key, _ in events)
            if exited or any(key.fd == reader for key, _ in events):
                while True:
                    try:
                        chunk = os.read(reader, 256)
                    except BlockingIOError:
                        break
                    if not chunk:
                        if reader in selector.get_map():
                            selector.unregister(reader)
                        break
                    if not invalid:
                        value += chunk
                        if len(value) > 256 or (b'\n' in value and value != (journal['token'] + '\n').encode()):
                            invalid = True
                        elif value == (journal['token'] + '\n').encode():
                            return 'acknowledged'
            if exited:
                return 'exited'
    finally:
        selector.close()
        os.close(reader)
        os.close(finished_reader)


def live_image_processes():
    target_info = os.lstat(journal['target'])
    found = []
    for pid in os.listdir('/proc'):
        if not pid.isdigit():
            continue
        try:
            proc = '/proc/' + pid
            if os.stat(proc).st_uid != os.getuid():
                continue
            try:
                executable = os.stat(proc + '/exe')
            except PermissionError:
                with open(proc + '/comm', encoding='utf-8') as file:
                    name = file.read().strip()
                expected = os.path.basename(journal['target']).encode()[:15].decode(errors='ignore')
                if name in (expected, 'fate-ui'):
                    raise RuntimeError('An application process could not be inspected')
                continue
            current_image = executable.st_dev == target_info.st_dev and executable.st_ino == target_info.st_ino
            previous_image = str(executable.st_dev) == journal.get('targetDevice') and str(executable.st_ino) == journal.get('targetInode')
            if current_image or previous_image:
                found.append(int(pid))
        except FileNotFoundError:
            pass
    return found


def wait_for_no_live_images():
    while True:
        processes = live_image_processes()
        if not processes:
            return
        if not hasattr(os, 'pidfd_open'):
            raise RuntimeError('Cannot safely wait for other AppImage processes')
        descriptors = []
        try:
            for pid in processes:
                try:
                    descriptors.append(os.pidfd_open(pid))
                except ProcessLookupError:
                    pass
            if not descriptors:
                continue
            selector = selectors.DefaultSelector()
            try:
                for descriptor in descriptors:
                    selector.register(descriptor, selectors.EVENT_READ)
                selector.select()
            finally:
                selector.close()
        finally:
            for descriptor in descriptors:
                os.close(descriptor)


def run_update():
    global safe_to_restore
    wait_for_exit(journal['parentPid'], journal['parentIdentity'])
    wait_for_no_live_images()
    if digest(journal['target']) != journal['previousDigest'] or digest(journal['backup']) != journal['previousDigest'] or digest(journal['staged']) != journal['updateDigest'] or not is_staged_identity(journal['staged']):
        raise RuntimeError('Update files changed before installation')
    current = os.lstat(journal['target'])
    if str(current.st_dev) != journal['targetDevice'] or str(current.st_ino) != journal['targetInode']:
        raise RuntimeError('The installed application changed before installation')
    journal['phase'] = 'installing'
    write_journal()
    target_gate = open_launch_gate(journal['target'])
    try:
        staged_gate = open_launch_gate(journal['staged'])
        try:
            if digest(journal['target']) != journal['previousDigest']:
                raise RuntimeError('The installed application changed before installation')
            current = file_snapshot(journal['target'])
            if (str(current[0]) != journal['targetDevice'] or str(current[1]) != journal['targetInode']
                    or not is_staged_identity(journal['staged']) or not gate_matches_path(target_gate, journal['target'])
                    or not gate_matches_path(staged_gate, journal['staged']) or live_image_processes()):
                raise RuntimeError('The installed application changed or is still running')
            staged = file_snapshot(journal['staged'])
            if digest(journal['staged']) != journal['updateDigest'] or file_snapshot(journal['staged']) != staged or file_snapshot(journal['target']) != current:
                raise RuntimeError('Update files changed before installation')
            os.replace(journal['staged'], journal['target'])
            sync_directory(os.path.dirname(journal['target']))
        finally:
            os.close(staged_gate)
    finally:
        os.close(target_gate)
    journal['phase'] = 'installed'
    write_journal()
    child, reader = launch(journal['target'], True)
    safe_to_restore = False
    result = await_acknowledgement(child, reader)
    if result == 'acknowledged':
        if digest(journal['target']) != journal['updateDigest'] or not is_staged_identity(journal['target']):
            raise RuntimeError('The application changed during startup')
        journal['phase'] = 'complete'
        write_journal()
        cleanup_confirmed_backup()
        remove_journal()
    else:
        journal['phase'] = 'unconfirmed'
        journal['error'] = 'The updated app did not acknowledge startup before exiting or the deadline. Automatic rollback was withheld because another instance may be running.'
        write_journal()


def cleanup_confirmed_backup():
    try:
        if digest(journal['backup']) != journal['previousDigest']:
            raise RuntimeError('The backup changed; manual inspection is required')
        os.unlink(journal['backup'])
        sync_directory(os.path.dirname(journal_path))
    except FileNotFoundError:
        pass


def cleanup_copies():
    for file_path, expected in ((journal['staged'], journal['updateDigest']), (journal['backup'], journal['previousDigest'])):
        try:
            if expected and digest(file_path) == expected:
                os.unlink(file_path)
        except FileNotFoundError:
            pass
    sync_directory(os.path.dirname(journal_path))


def run_recovery(config):
    global journal, journal_path
    journal = read_journal(config['target'])
    if not journal or process_identity(journal['ownerPid']) == journal['ownerIdentity']:
        print('SKIP', flush=True)
        return
    journal_path = journal['journalPath']
    suffix = journal['staged'][len(journal['target'] + '.update-'):]
    temporary = journal_path + '.' + suffix + '.tmp'
    try:
        linked = os.lstat(temporary)
        info = os.lstat(journal_path)
        if linked.st_dev == info.st_dev and linked.st_ino == info.st_ino:
            os.unlink(temporary)
            sync_directory(os.path.dirname(journal_path))
    except FileNotFoundError:
        pass
    if journal['phase'] in ('preparing', 'complete', 'restored'):
        if journal['phase'] == 'preparing':
            cleanup_copies()
        elif journal['phase'] == 'complete':
            cleanup_confirmed_backup()
        remove_journal()
        print('SKIP', flush=True)
        return
    current = digest(journal['target'])
    if current == journal['previousDigest']:
        cleanup_copies()
        remove_journal()
        print('SKIP', flush=True)
        return
    if current != journal['updateDigest'] or not is_staged_identity(journal['target']) or not journal['previousDigest'] or digest(journal['backup']) != journal['previousDigest']:
        raise RuntimeError('The application or its backup changed; manual recovery is required')
    journal['parentPid'] = config['parentPid']
    journal['parentIdentity'] = config['parentIdentity']
    journal['ownerPid'] = os.getpid()
    journal['ownerIdentity'] = process_identity(os.getpid())
    journal['phase'] = 'recovering'
    write_journal()
    print('READY', flush=True)
    try:
        confirmation = sys.stdin.buffer.readline(4)
    except OSError:
        confirmation = b''
    if confirmation == b'OK\n':
        if digest(journal['target']) != journal['updateDigest'] or not is_staged_identity(journal['target']):
            raise RuntimeError('The application changed during recovery')
        journal['phase'] = 'complete'
        write_journal()
        cleanup_confirmed_backup()
        remove_journal()
        return
    if confirmation:
        raise RuntimeError('Invalid recovery response')
    wait_for_exit(journal['parentPid'], journal['parentIdentity'])
    journal['phase'] = 'failed'
    journal['error'] = 'The app did not acknowledge recovery. Automatic rollback was withheld because another instance may have started.'
    write_journal()


def manual_recovery(target):
    global journal, journal_path
    if os.getuid() == 0 or os.getuid() != os.geteuid() or os.getgid() == 0 or os.getgid() != os.getegid() or 0 in os.getgroups():
        raise RuntimeError('Recovery requires an unprivileged user')
    if not os.path.isabs(target) or os.path.realpath(os.path.dirname(target)) != os.path.dirname(target):
        raise RuntimeError('The AppImage path must be absolute and canonical')
    info = os.stat(os.path.dirname(target))
    if info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise RuntimeError('The AppImage directory is not secure')
    lock_fd = os.open(target + '.fate-update.lock', os.O_RDWR | os.O_NOFOLLOW)
    try:
        lock_info = os.fstat(lock_fd)
        if not stat.S_ISREG(lock_info.st_mode) or lock_info.st_uid != os.getuid() or lock_info.st_nlink != 1 or lock_info.st_mode & 0o077:
            raise RuntimeError('The update lock is not private')
        fcntl.flock(lock_fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        journal = read_journal(target)
        if not journal or os.path.abspath(sys.argv[0]) != journal['recoveryPath'] or digest(journal['recoveryPath']) != journal['recoveryDigest']:
            raise RuntimeError('The recovery journal or helper is invalid')
        if process_identity(journal['ownerPid']) == journal['ownerIdentity']:
            raise RuntimeError('The update owner is still running')
        if live_image_processes():
            raise RuntimeError('The AppImage is still running')
        journal_path = journal['journalPath']
        if journal['phase'] not in ('preparing', 'complete', 'restored'):
            restore()
        if journal['phase'] == 'complete':
            cleanup_confirmed_backup()
        else:
            cleanup_copies()
        remove_journal()
        print('Recovery completed. Inspect the AppImage before starting it.')
    finally:
        os.close(lock_fd)


def main():
    global journal, journal_path, safe_to_restore, launch_env, launch_args, launch_cwd
    if len(sys.argv) == 3 and sys.argv[1] == 'recover':
        safe_to_restore = False
        manual_recovery(sys.argv[2])
        return
    line = sys.stdin.buffer.readline(65537)
    if not line.endswith(b'\n') or len(line) > 65536:
        raise RuntimeError('Invalid handoff')
    config = json.loads(line)
    if not hasattr(os, 'pidfd_open'):
        raise RuntimeError('The update helper requires Linux pidfd support')
    descriptor = os.pidfd_open(os.getpid())
    os.close(descriptor)
    launch_env = config['launchEnv']
    launch_args = config['launchArgs']
    launch_cwd = config['launchCwd']
    if config.get('mode') == 'recover':
        safe_to_restore = False
        run_recovery(config)
        return
    journal = config['journal']
    journal_path = journal['journalPath']
    journal['ownerPid'] = os.getpid()
    journal['ownerIdentity'] = process_identity(os.getpid())
    if not journal['ownerIdentity']:
        raise RuntimeError('Cannot identify update helper')
    suffix = journal['staged'][len(journal['target'] + '.update-'):]
    temporary = journal_path + '.' + suffix + '.tmp'
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as file:
            json.dump(journal, file, separators=(',', ':'))
            file.flush()
            os.fsync(file.fileno())
        os.link(temporary, journal_path)
        os.unlink(temporary)
        sync_directory(os.path.dirname(journal_path))
    except BaseException:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
        journal_path = None
        raise
    print('LOCKED', flush=True)
    line = sys.stdin.buffer.readline(65537)
    if not line.endswith(b'\n') or len(line) > 65536:
        raise RuntimeError('Invalid preparation response')
    prepared = json.loads(line)
    if prepared.get('cancel') is True:
        cleanup_copies()
        remove_journal()
        return
    journal['stagedDevice'] = prepared['stagedDevice']
    journal['stagedInode'] = prepared['stagedInode']
    journal['phase'] = 'prepared'
    write_journal()
    print('READY', flush=True)
    try:
        data = sys.stdin.buffer.read()
    except OSError:
        data = b''
    if data:
        raise RuntimeError('Invalid handoff data')
    run_update()


try:
    main()
except BaseException as error:
    if len(sys.argv) == 3 and sys.argv[1] == 'recover':
        print('Recovery failed: ' + str(error), file=sys.stderr)
    if journal and journal_path and not (len(sys.argv) == 3 and sys.argv[1] == 'recover'):
        try:
            journal['error'] = str(error)
            write_journal()
            if safe_to_restore and journal.get('previousDigest') and process_identity(journal['parentPid']) != journal['parentIdentity']:
                current = os.lstat(journal['target'])
                if (str(current.st_dev) == journal['targetDevice'] and str(current.st_ino) == journal['targetInode']
                        and digest(journal['target']) == journal['previousDigest']):
                    journal['phase'] = 'restored'
                    write_journal()
                    cleanup_copies()
                    remove_journal()
                    launch(journal['target'], False)
                else:
                    journal['phase'] = 'failed'
                    write_journal()
        except BaseException:
            pass
    sys.exit(1)
