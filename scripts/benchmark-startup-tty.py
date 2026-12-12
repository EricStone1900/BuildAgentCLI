"""Measure Ink welcome and first model response in a new PTY on POSIX."""
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def run(node, cli, fixture):
    start = time.perf_counter()
    pid, fd = pty.fork()
    if pid == 0:
        os.execv(node, [node, "--import", fixture, cli, "agent"])
    try:
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 35, 100, 0, 0))

        def wait_for(marker):
            deadline = time.monotonic() + 8
            output = b""
            while marker not in output:
                remaining = deadline - time.monotonic()
                if remaining <= 0 or not select.select([fd], [], [], remaining)[0]:
                    raise RuntimeError("Timed out waiting for " + repr(marker))
                try:
                    chunk = os.read(fd, 65536)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    chunk = b""
                if not chunk:
                    raise RuntimeError(output.decode(errors="replace"))
                output += chunk

        wait_for("Esc 退出".encode())
        welcome = (time.perf_counter() - start) * 1000
        start = time.perf_counter()
        os.write(fd, b"benchmark\r")
        wait_for(b"benchmark-ok")
        response = (time.perf_counter() - start) * 1000
        return [welcome, response]
    finally:
        if not os.waitpid(pid, os.WNOHANG)[0]:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
        os.close(fd)


if __name__ == "__main__":
    node, cli, fixture, count = sys.argv[1:]
    print(json.dumps([run(node, cli, fixture) for _ in range(int(count) + 1)][1:]))
