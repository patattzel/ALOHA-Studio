#!/usr/bin/env python3
"""Minimal PTY bridge for ALOHA Studio interactive CLI login & Kernbox terminal.

Protocol over stdin/stdout (newline-delimited JSON on fd 0/1 would conflict with raw bytes,
so this bridge uses raw stdout for terminal output and raw stdin for keyboard input, with
optional resize via SIGWINCH or ESC-based OSC resize sequence handled cleanly).
"""
import errno
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def set_winsize(fd: int, rows: int, cols: int) -> None:
    try:
        winsize = struct.pack("HHHH", max(4, rows), max(20, cols), 0, 0)
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)
    except OSError:
        pass


def main() -> int:
    if len(sys.argv) < 4:
        sys.stderr.write("Usage: pty-bridge.py <cols> <rows> <command> [args...]\n")
        return 2

    cols = int(sys.argv[1])
    rows = int(sys.argv[2])
    cmd = sys.argv[3:]

    pid, master_fd = pty.fork()
    if pid == 0:
        os.environ.setdefault("TERM", "xterm-256color")
        os.environ["COLUMNS"] = str(cols)
        os.environ["LINES"] = str(rows)
        try:
            os.execvp(cmd[0], cmd)
        except Exception as exc:
            sys.stderr.write(f"Failed to exec {cmd[0]}: {exc}\n")
            os._exit(127)

    set_winsize(master_fd, rows, cols)

    # pty.fork creates a separate session. The launcher's process group
    # cannot terminate jobs in it, including the foreground job of bash.
    stopping = None
    groups = {pid}

    def signal_jobs(sig):
        try:
            foreground = os.tcgetpgrp(master_fd)
            if foreground > 0 and foreground != os.getpgrp():
                groups.add(foreground)
        except OSError:
            pass
        for group in groups:
            try:
                os.killpg(group, sig)
            except OSError:
                pass

    def forward_term(_signum, _frame):
        nonlocal stopping
        if stopping is None:
            stopping = time.monotonic() + 0.6
            signal_jobs(signal.SIGHUP)

    signal.signal(signal.SIGTERM, forward_term)
    signal.signal(signal.SIGINT, forward_term)

    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    os.set_blocking(master_fd, False)
    os.set_blocking(stdin_fd, False)

    stdin_open = True
    pending = bytearray()
    while True:
        if stopping is not None and time.monotonic() >= stopping:
            signal_jobs(signal.SIGKILL)
            break
        rlist = [master_fd]
        if stdin_open and len(pending) < 65536:
            rlist.append(stdin_fd)
        try:
            readable, writable, _ = select.select(rlist, [master_fd] if pending else [], [], 0.25)
        except InterruptedError:
            continue

        if master_fd in readable:
            try:
                data = os.read(master_fd, 4096)
                if not data:
                    break
                os.write(stdout_fd, data)
            except OSError as exc:
                if exc.errno in (errno.EIO, errno.EBADF):
                    break
                if exc.errno != errno.EAGAIN:
                    raise

        if master_fd in writable:
            try:
                written = os.write(master_fd, pending)
                del pending[:written]
            except BlockingIOError:
                pass
            except OSError as exc:
                if exc.errno in (errno.EIO, errno.EBADF):
                    break
                raise

        if stdin_open and stdin_fd in readable:
            try:
                data = os.read(stdin_fd, 4096)
                if not data:
                    stdin_open = False
                    forward_term(None, None)
                else:
                    # Support inline resize control sequence: \x1b]9999;cols;rows\x07
                    while b"\x1b]9999;" in data:
                        idx = data.find(b"\x1b]9999;")
                        end = data.find(b"\x07", idx)
                        if end == -1:
                            break
                        before = data[:idx]
                        payload = data[idx + 7 : end].decode("ascii", errors="ignore")
                        after = data[end + 1 :]
                        if before:
                            pending.extend(before)
                        parts = payload.split(";")
                        if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                            set_winsize(master_fd, int(parts[1]), int(parts[0]))
                            try:
                                os.kill(pid, signal.SIGWINCH)
                            except OSError:
                                pass
                        data = after
                    if data:
                        pending.extend(data)
            except OSError as exc:
                if exc.errno != errno.EAGAIN:
                    stdin_open = False
                    forward_term(None, None)

        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid == pid:
            if stopping is not None:
                signal_jobs(signal.SIGKILL)
            # Drain remaining master output
            while True:
                try:
                    rem = os.read(master_fd, 4096)
                    if not rem:
                        break
                    os.write(stdout_fd, rem)
                except OSError:
                    break
            try:
                os.close(master_fd)
            except OSError:
                pass
            if os.WIFEXITED(status):
                return os.WEXITSTATUS(status)
            return 128 + os.WTERMSIG(status)

    if stopping is not None:
        signal_jobs(signal.SIGKILL)
    _, status = os.waitpid(pid, 0)
    try:
        os.close(master_fd)
    except OSError:
        pass
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else 1


if __name__ == "__main__":
    sys.exit(main())
