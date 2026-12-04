#!/usr/bin/env python3
"""Run a command in a pseudo-terminal for tests.

stdin: one JSON object per line: {"write": "<text>"} | {"resize": [cols, rows]} | {"signal": "TERM"}
stdout: raw bytes the program wrote to the terminal.
Exit status: the child's exit status (128+signal when killed). Linux/macOS only.
"""
import fcntl, json, os, pty, select, signal, struct, sys, termios

def main():
    cols, rows = int(sys.argv[1]), int(sys.argv[2])
    cmd = sys.argv[3:]
    pid, fd = pty.fork()
    if pid == 0:
        os.execvp(cmd[0], cmd)
    def size(c, r):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', r, c, 0, 0))
    size(cols, rows)
    os.kill(pid, signal.SIGWINCH)
    inbuf = b''
    stdin_open = True
    out = sys.stdout.buffer
    while True:
        rl = [fd] + ([sys.stdin.fileno()] if stdin_open else [])
        try:
            r, _, _ = select.select(rl, [], [], 0.05)
        except InterruptedError:
            continue
        if fd in r:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b''
            if not data:
                break
            out.write(data); out.flush()
        if sys.stdin.fileno() in r:
            chunk = os.read(sys.stdin.fileno(), 65536)
            if not chunk:
                stdin_open = False
            inbuf += chunk
            while b'\n' in inbuf:
                line, inbuf = inbuf.split(b'\n', 1)
                if not line.strip():
                    continue
                msg = json.loads(line)
                if 'write' in msg:
                    os.write(fd, msg['write'].encode('utf-8'))
                elif 'resize' in msg:
                    size(*msg['resize'])
                    os.kill(pid, signal.SIGWINCH)
                elif 'signal' in msg:
                    os.kill(pid, getattr(signal, 'SIG' + msg['signal']))
        # child gone?
        wpid, status = os.waitpid(pid, os.WNOHANG)
        if wpid:
            # drain
            try:
                while True:
                    data = os.read(fd, 65536)
                    if not data: break
                    out.write(data)
            except OSError:
                pass
            out.flush()
            sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else (status >> 8))
    _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status) if hasattr(os, 'waitstatus_to_exitcode') else (status >> 8))

main()
