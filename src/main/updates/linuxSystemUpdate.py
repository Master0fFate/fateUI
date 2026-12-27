"""One approved Linux install. Only verified bytes travel over stdin.

This helper never opens the app's user-controlled download path, starts a GUI,
runs the new AppImage or accepts a command to execute.
"""
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile


def require(ok):
    if not ok:
        raise ValueError('Unsafe update')


def receive(file, request):
    remaining = request['size']
    require(0 < remaining <= 2**31 and re.fullmatch('[a-f0-9]{64}', request['sha256']))
    digest = hashlib.sha256()
    while remaining:
        block = sys.stdin.buffer.read(min(remaining, 1024 * 1024))
        require(block)
        file.write(block)
        digest.update(block)
        remaining -= len(block)
    file.flush()
    os.fsync(file.fileno())
    require(digest.hexdigest() == request['sha256'])


def confirm():
    print('VERIFIED', flush=True)
    require(sys.stdin.buffer.readline(9) == b'INSTALL\n')


def debian(request):
    # A private copy prevents a swap during the graphical authorization prompt.
    with tempfile.TemporaryDirectory(dir='/var/tmp', prefix='fate-ui-') as folder:
        package = folder + '/fateui.deb'
        with open(package, 'xb') as file:
            receive(file, request)
        fields = subprocess.check_output(
            ['/usr/bin/dpkg-deb', '--show', '--showformat=${Package} ${Version} ${Architecture}', package],
            stdin=subprocess.DEVNULL, text=True)
        version = request['version'].replace('-', '~', 1)
        require(fields == 'fateui ' + version + ' amd64')
        manifest_path = '/var/lib/dpkg/info/fateui.list'
        info = os.lstat(manifest_path)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == 0 and not info.st_mode & 0o022)
        with open(manifest_path, encoding='utf-8') as manifest:
            require('/opt/Fate UI/fate-ui' in manifest.read().splitlines())
        confirm()
        # Package scripts expect the usual system umask. The incoming file
        # is still protected by the private directory and its own mode.
        os.umask(0o022)
        subprocess.run(['/usr/bin/dpkg', '--refuse-downgrade', '--install', package],
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, check=True)
        installed = subprocess.check_output(
            ['/usr/bin/dpkg-query', '--show', '--showformat=${db:Status-Status} ${Version} ${Architecture}', 'fateui'],
            stdin=subprocess.DEVNULL, text=True)
        if installed != 'installed ' + version + ' amd64':
            raise OSError('The package manager did not confirm the requested version.')


def open_parent(target, owner):
    require(target == os.path.realpath(target) and target.endswith('.AppImage'))
    flags = os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW
    directory = os.open('/', flags)
    try:
        for part in os.path.dirname(target).split('/')[1:]:
            require(part not in ('', '.', '..'))
            child = os.open(part, flags, dir_fd=directory)
            os.close(directory)
            directory = child
            info = os.fstat(directory)
            require(info.st_uid in (0, owner) and not info.st_mode & 0o022)
        return directory
    except BaseException:
        os.close(directory)
        raise


def appimage(request):
    target = request['target']
    name = os.path.basename(target)
    owner = request['owner']
    require(owner in (0, int(os.environ.get('PKEXEC_UID', '0'))))
    directory = open_parent(target, owner)
    suffix = os.urandom(16).hex()
    staged = '.fate-stage-' + suffix
    backup = name + '.backup-' + suffix

    def current():
        info = os.stat(name, dir_fd=directory, follow_symlinks=False)
        require(stat.S_ISREG(info.st_mode) and info.st_uid == owner and info.st_nlink == 1
                and not info.st_mode & 0o7022 and info.st_mode & 0o111)
        require(str(info.st_ino) == request['inode'] and str(info.st_dev) == request['device']
                and str(info.st_ctime_ns) == request['ctime'])
        try:
            os.stat(name + '.fate-update.json', dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            return info
        raise ValueError('Unresolved update')

    try:
        original = current()
        old_fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(old_fd, 'rb') as previous:
            require(os.path.samestat(original, os.fstat(previous.fileno())))
            header = previous.read(20)
            require(len(header) == 20 and header[:6] == b'\x7fELF\x02\x01' and header[8:11] == b'AI\x02')
        fd = os.open(staged, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        try:
            with os.fdopen(fd, 'w+b') as file:
                receive(file, request)
                file.seek(0)
                require(file.read(20) == header)
                confirm()
                current()
                require(os.path.samestat(os.fstat(directory), os.stat(os.path.dirname(target), follow_symlinks=False)))
                require(os.path.samestat(os.fstat(fd), os.stat(staged, dir_fd=directory, follow_symlinks=False)))
                os.fchown(fd, original.st_uid, original.st_gid)
                os.fchmod(fd, original.st_mode & 0o777)
                os.fsync(fd)
                # Atomic rename on the same filesystem. The running FUSE mount
                # keeps reading its original inode, also retained as a backup.
                os.link(name, backup, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
                try:
                    os.fsync(directory)
                    os.replace(staged, name, src_dir_fd=directory, dst_dir_fd=directory)
                except BaseException:
                    os.unlink(backup, dir_fd=directory)
                    raise
                os.fsync(directory)
        finally:
            try:
                os.unlink(staged, dir_fd=directory)
            except FileNotFoundError:
                pass
    finally:
        os.close(directory)


def main():
    require(os.getuid() == os.geteuid() == 0)
    os.umask(0o077)
    print('READY', flush=True)
    request = json.loads(sys.stdin.buffer.readline(8192))
    if request['action'] == 'install-deb':
        debian(request)
    elif request['action'] == 'install-appimage':
        appimage(request)
    else:
        raise ValueError('Unsupported action')
    print('DONE', flush=True)


if __name__ == '__main__':
    try:
        main()
    except (ValueError, KeyError, TypeError):
        sys.exit(10)
    except (OSError, subprocess.SubprocessError):
        sys.exit(11)
