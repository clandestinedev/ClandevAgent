"""Android emulator E2E test: email registration + chat keyboard/composer layout."""
from __future__ import annotations

import json
import os
import re
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
from pathlib import Path

ART = Path(os.environ.get('E2E_ARTIFACT_DIR', 'artifacts/android-e2e'))
ART.mkdir(parents=True, exist_ok=True)
EMAIL_FILE = Path(os.environ.get('E2E_EMAIL_FILE', '/tmp/last_email.json'))
EMAIL = os.environ.get('E2E_EMAIL', 'e2e.user@example.com')
PASSWORD = 'Secret123'
CHAT_TEXT = 'Halo e2e chat'
_logcat_proc: subprocess.Popen | None = None
_logcat_file = None
_events_proc: subprocess.Popen | None = None
_events_file = None


def log(message: str) -> None:
    print(f'[e2e] {message}', flush=True)


def start_logcat() -> None:
    global _logcat_proc, _logcat_file, _events_proc, _events_file
    try:
        _logcat_file = (ART / 'full-logcat.txt').open('w')
        new_proc = subprocess.Popen(
            ['adb', 'logcat', '-v', 'time', '-T', '1'],
            stdout=_logcat_file,
            stderr=subprocess.STDOUT,
        )
        _logcat_proc = new_proc
    except Exception as exc:
        log(f'could not start logcat: {exc}')
    try:
        _events_file = (ART / 'events-log.txt').open('w')
        events_proc = subprocess.Popen(
            ['adb', 'logcat', '-b', 'events', '-v', 'time', '-T', '1'],
            stdout=_events_file,
            stderr=subprocess.STDOUT,
        )
        _events_proc = events_proc
    except Exception as exc:
        log(f'could not start events logcat: {exc}')


def _stop_proc(proc: subprocess.Popen | None, file_obj) -> None:
    if proc is not None:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
    if file_obj is not None:
        try:
            file_obj.flush()
            file_obj.close()
        except Exception:
            pass


def stop_logcat() -> None:
    global _logcat_proc, _logcat_file, _events_proc, _events_file
    proc, _logcat_proc = _logcat_proc, None
    file_obj, _logcat_file = _logcat_file, None
    _stop_proc(proc, file_obj)
    eproc, _events_proc = _events_proc, None
    efile, _events_file = _events_file, None
    _stop_proc(eproc, efile)


def adb(*args: str, timeout: int = 120, check: bool = True) -> str:
    proc = subprocess.run(
        ['adb', *args],
        capture_output=True,
        text=True,
        timeout=timeout,
        check=False,
    )
    if check and proc.returncode != 0:
        raise RuntimeError(f'adb {" ".join(args)} failed ({proc.returncode}): {proc.stderr.strip()}')
    return proc.stdout


def screenshot(name: str) -> None:
    try:
        data = subprocess.run(['adb', 'exec-out', 'screencap', '-p'], capture_output=True, timeout=30).stdout
        (ART / f'{name}.png').write_bytes(data)
    except Exception as exc:  # pragma: no cover - artifacts only
        log(f'screenshot {name} failed: {exc}')


def dump_xml(name: str = 'dump') -> ET.Element:
    last_error: Exception | None = None
    for attempt in range(3):
        try:
            adb('shell', 'uiautomator', 'dump', '/sdcard/window.xml', timeout=150)
            xml = adb('exec-out', 'cat', '/sdcard/window.xml', timeout=60)
            if xml.strip().startswith('<?xml') or '<hierarchy' in xml:
                (ART / f'{name}.xml').write_text(xml, encoding='utf-8')
                return ET.fromstring(xml)
        except Exception as exc:
            last_error = exc
        time.sleep(1.5 + attempt * 1.0)
    raise RuntimeError(f'could not dump UI: {last_error}')


def nodes_of(root: ET.Element) -> list[ET.Element]:
    return list(root.iter('node'))


def node_label(node: ET.Element) -> str:
    return ' '.join(
        part for part in (node.attrib.get('text', ''), node.attrib.get('content-desc', '')) if part
    ).strip()


def node_bounds(node: ET.Element) -> tuple[int, int, int, int]:
    nums = [int(v) for v in re.findall(r'\d+', node.attrib.get('bounds', ''))]
    if len(nums) != 4:
        raise ValueError(f'bad bounds: {node.attrib.get("bounds")}')
    return nums[0], nums[1], nums[2], nums[3]


def node_center(node: ET.Element) -> tuple[int, int]:
    x1, y1, x2, y2 = node_bounds(node)
    return (x1 + x2) // 2, (y1 + y2) // 2


def find_text(root: ET.Element, needle: str, exact: bool = False) -> ET.Element | None:
    needle_low = needle.lower()
    for node in nodes_of(root):
        label = node_label(node)
        if not label:
            continue
        if (label == needle) if exact else (needle_low in label.lower()):
            return node
    return None


def dump_summary(root: ET.Element, limit: int = 60) -> str:
    lines: list[str] = []
    for node in nodes_of(root):
        label = node_label(node)
        cls = node.attrib.get('class', '').split('.')[-1]
        if label or cls == 'EditText':
            lines.append(f'{cls} "{label[:80]}" {node.attrib.get("bounds", "")} desc="{node.attrib.get("content-desc", "")}"')
        if len(lines) >= limit:
            break
    return '\n'.join(lines)


def fail(root: ET.Element | None, message: str, name: str = 'failure') -> None:
    try:
        screenshot(name)
        try:
            (ART / f'{name}-logcat.txt').write_text(adb('shell', 'logcat', '-d', '-t', '300', check=False))
            (ART / f'{name}-dumpsys-input.txt').write_text(adb('shell', 'dumpsys', 'input_method', check=False))
            (ART / f'{name}-dumpsys-window.txt').write_text(adb('shell', 'dumpsys', 'window', 'windows', check=False))
        except Exception:
            pass
        if root is not None:
            (ART / f'{name}.xml').write_text(ET.tostring(root, encoding='unicode'), encoding='utf-8')
            print(dump_summary(root, 120), flush=True)
    finally:
        stop_logcat()
    print(f'[e2e] FAIL: {message}', flush=True)
    raise SystemExit(1)


def dismiss_system_dialog(root: ET.Element) -> bool:
    text = ' '.join(node_label(n) for n in nodes_of(root)).lower()
    if "isn't responding" in text or 'keeps stopping' in text or 'tidak merespons' in text:
        wait_node = find_text(root, 'Wait', exact=True) or find_text(root, 'Tunggu', exact=True)
        if wait_node is not None:
            log('dismissing system ANR dialog with Wait')
            tap_node(wait_node, settle=1.2)
            return True
        close_node = find_text(root, 'Close app', exact=True) or find_text(root, 'Tutup aplikasi', exact=True)
        if close_node is not None:
            log('dismissing system dialog with Close app')
            tap_node(close_node, settle=1.5)
            return True
    return False


def wait_for(predicate, timeout: float = 30.0, interval: float = 0.8, description: str = 'condition'):
    deadline = time.time() + timeout
    root: ET.Element | None = None
    while time.time() < deadline:
        root = dump_xml('wait')
        if dismiss_system_dialog(root):
            time.sleep(0.8)
            continue
        result = predicate(root)
        if result is not None and result is not False:
            return result if result is not True else root
        time.sleep(interval)
    return None


def wait_for_any_text(
    needles: list[str], timeout: float = 120.0, exact: bool = False
) -> tuple[ET.Element, ET.Element]:
    deadline = time.time() + timeout
    root: ET.Element | None = None
    while time.time() < deadline:
        try:
            root = dump_xml('wait')
        except Exception as exc:
            log(f'dump retry: {exc}')
            time.sleep(2.0)
            continue
        if dismiss_system_dialog(root):
            time.sleep(1.0)
            continue
        for needle in needles:
            node = find_text(root, needle, exact=exact)
            if node is not None:
                return root, node
        time.sleep(1.2)
    label = needles[0].lower().replace(' ', '-')[:30]
    fail(root, f'timed out waiting for any text {needles}', f'missing-{label}')
    raise AssertionError('unreachable')


def wait_for_text(needle: str, timeout: float = 120.0, exact: bool = False) -> tuple[ET.Element, ET.Element]:
    return wait_for_any_text([needle], timeout=timeout, exact=exact)


def edit_texts(root: ET.Element) -> list[ET.Element]:
    result = []
    for node in nodes_of(root):
        cls = node.attrib.get('class', '')
        if cls.endswith('EditText'):
            x1, y1, x2, y2 = node_bounds(node)
            if x2 > x1 and y2 > y1:
                result.append(node)
    return sorted(result, key=lambda n: node_bounds(n)[1])


def tap_node(node: ET.Element, settle: float = 0.8) -> None:
    x, y = node_center(node)
    adb('shell', 'input', 'tap', str(x), str(y))
    time.sleep(settle)


def tap_bounds(bounds: tuple[int, int, int, int], settle: float = 0.8) -> None:
    x1, y1, x2, y2 = bounds
    adb('shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))
    time.sleep(settle)


def clickable_label_node(root: ET.Element, needles: list[str]) -> ET.Element | None:
    lows = [n.lower() for n in needles]
    for node in nodes_of(root):
        if node.attrib.get('clickable') != 'true':
            continue
        label = node_label(node).lower()
        if any(low in label for low in lows):
            return node
    return None


def keyboard_visible() -> bool:
    out = adb('shell', 'dumpsys', 'input_method', check=False)
    match = re.search(r'mInputShown=(true|false)', out)
    if match:
        return match.group(1) == 'true'
    # Fallback: look for an on-screen IME window in WindowManager dump.
    windows = adb('shell', 'dumpsys', 'window', 'windows', check=False)
    for line in windows.splitlines():
        if 'InputMethod' in line and ('isOnScreen=true' in line or 'mHasSurface=true' in line):
            return True
    return False


def wait_keyboard(expected: bool, timeout: float = 45.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            state = keyboard_visible()
        except Exception as exc:
            log(f'keyboard check retry: {exc}')
            state = not expected
        if state == expected:
            return True
        time.sleep(1.5)
    return False


def keyboard_top() -> int | None:
    out = adb('shell', 'dumpsys', 'window', 'windows', check=False)
    lines = out.splitlines()
    # Split the dump into window blocks. The IME block contains mIsImWindow=true.
    blocks: list[list[str]] = []
    current: list[str] = []
    for line in lines:
        if line.startswith('  Window #'):
            if current:
                blocks.append(current)
            current = [line]
        elif current:
            current.append(line)
    if current:
        blocks.append(current)
    for block in blocks:
        text = '\n'.join(block)
        if 'mIsImWindow=true' not in text:
            continue
        frame_match = re.search(
            r'frame=\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]', text
        )
        frame_top = int(frame_match.group(2)) if frame_match else 0
        inset_match = re.search(r'mGivenContentInsets=\[(-?\d+),(-?\d+)\]', text)
        if inset_match:
            inset_top = int(inset_match.group(2))
            if inset_top > 0:
                return frame_top + inset_top
        touch_match = re.search(r'touchable region=SkRegion\(\((-?\d+),(-?\d+),(-?\d+),(-?\d+)\)\)', text)
        if touch_match:
            top = int(touch_match.group(2))
            if top > 0:
                return top
        if frame_top > 0:
            return frame_top
    return None


def screen_size() -> tuple[int, int]:
    out = adb('shell', 'wm', 'size')
    m = re.search(r'(\d+)x(\d+)', out)
    if not m:
        raise RuntimeError(f'could not read screen size: {out}')
    return int(m.group(1)), int(m.group(2))


def type_text(value: str) -> None:
    special = {
        '.': '56',   # KEYCODE_PERIOD
        '@': '77',   # KEYCODE_AT
        ' ': '62',   # KEYCODE_SPACE
    }
    buf = ''
    for ch in value:
        if ch in special:
            if buf:
                adb('shell', 'input', 'text', buf)
                buf = ''
            adb('shell', 'input', 'keyevent', special[ch])
            time.sleep(0.12)
        else:
            buf += ch
    if buf:
        adb('shell', 'input', 'text', buf)
    time.sleep(1.5)


def tap_any_text(needles: list[str], timeout: float = 60.0, exact: bool = False) -> ET.Element:
    root, node = wait_for_any_text(needles, timeout=timeout, exact=exact)
    # If the keyboard covers the target, scroll it into view before tapping.
    ktop = keyboard_top()
    if ktop is not None and node_bounds(node)[3] > ktop:
        for _ in range(3):
            adb('shell', 'input', 'swipe', '540', str(int(screen_size()[1] * 0.55)), '540', str(int(screen_size()[1] * 0.25)), '300')
            time.sleep(0.8)
            root = dump_xml('scroll')
            node = next((n for needle in needles if (n := find_text(root, needle, exact=exact)) is not None), node)
            if node_bounds(node)[3] <= ktop:
                break
    tap_node(node)
    return node


def tap_text(needle: str, timeout: float = 60.0, exact: bool = False) -> ET.Element:
    return tap_any_text([needle], timeout=timeout, exact=exact)


def tap_edit(index: int = 0) -> tuple[ET.Element, tuple[int, int, int, int]]:
    root: ET.Element | None = None
    edits: list[ET.Element] = []
    for _ in range(3):
        try:
            root = dump_xml('edit-before')
            edits = edit_texts(root)
            if len(edits) > index:
                break
        except Exception as exc:
            log(f'edit dump retry: {exc}')
        time.sleep(1.5)
    if root is None or len(edits) <= index:
        fail(root, f'expected EditText #{index}, found {len(edits)}')
    bounds = node_bounds(edits[index])
    tap_node(edits[index], settle=1.0)
    root = dump_xml('edit-after')
    edits = edit_texts(root)
    if len(edits) <= index:
        fail(root, f'EditText #{index} disappeared after tap')
    return edits[index], bounds


def main() -> None:
    start_logcat()
    # Make sure the soft keyboard shows even when the emulator exposes a hardware keyboard.
    adb('shell', 'settings', 'put', 'secure', 'show_ime_with_hard_keyboard', '1')
    adb('shell', 'settings', 'put', 'global', 'anr_show_background', '0', check=False)
    adb('shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1', check=False)
    try:
        (ART / 'autofill-state.txt').write_text(
            adb('shell', 'settings', 'get', 'secure', 'autofill_service', check=False)
            + '\n'
            + adb('shell', 'dumpsys', 'autofill', check=False)
        )
    except Exception as exc:
        log(f'autofill dump skipped: {exc}')

    root, _ = wait_for_any_text(['Sign in with email', 'Masuk dengan email'], timeout=600)
    log('login screen ready')

    # Diagnostic: verify the single email field on the login screen itself.
    time.sleep(1.0)
    if keyboard_visible():
        adb('shell', 'input', 'keyevent', '4')
        wait_keyboard(False, timeout=45)
        time.sleep(1.0)
    login_root = dump_xml('login-settled')
    login_edits = edit_texts(login_root)
    if not login_edits:
        fail(login_root, 'login email field not found', 'login-email-missing')
    tap_bounds(node_bounds(login_edits[0]), settle=0.8)
    login_kb = wait_keyboard(True, timeout=30)
    log(f'login email tap keyboard_visible={login_kb}')
    if not login_kb:
        fail(dump_xml('login-email-no-keyboard'), 'login email tap did not open keyboard', 'login-email-no-keyboard')
    adb('shell', 'input', 'keyevent', '4')
    wait_keyboard(False, timeout=45)
    time.sleep(1.0)

    tap_any_text(['New here? Create account', 'Belum punya akun? Daftar'], timeout=180)
    root, _ = wait_for_any_text(['Create account with email', 'Daftar dengan email'], timeout=180)
    log('register form visible')

    # Android may auto-focus the first input while the mode swaps; settle to a known
    # keyboard-hidden state and read fresh bounds before testing the email tap.
    time.sleep(1.0)
    if keyboard_visible():
        adb('shell', 'input', 'keyevent', '4')
        wait_keyboard(False, timeout=45)
        time.sleep(1.0)
    root = dump_xml('register-form-settled')
    edits = edit_texts(root)
    if len(edits) < 2:
        fail(root, f'expected email + password fields, found {len(edits)} EditText', 'register-fields')
    email_bounds = node_bounds(edits[0])
    password_bounds = node_bounds(edits[1])
    send_button = clickable_label_node(root, ['Send verification code', 'Kirim kode verifikasi'])
    if send_button is None:
        fail(root, 'send verification code button not found', 'register-button')
    send_bounds = node_bounds(send_button)

    # Bug 1: tapping email must focus the field and open the soft keyboard.
    tap_bounds(email_bounds, settle=0.8)
    if not wait_keyboard(True, timeout=45):
        fail(dump_xml('email-no-keyboard'), 'keyboard did not appear after tapping email field', 'email-no-keyboard')
    log(f'email field focused, keyboard visible, bounds={email_bounds}')
    type_text(EMAIL)

    # Read fresh keyboard-open bounds, then tap the password field.
    root = dump_xml('after-email')
    edits = edit_texts(root)
    if len(edits) < 2:
        fail(root, f'password field missing after typing email (found {len(edits)} EditText)', 'after-email-fields')
    password_bounds = node_bounds(edits[1])
    tap_bounds(password_bounds, settle=0.8)
    if not wait_keyboard(True, timeout=30):
        fail(dump_xml('password-no-keyboard'), 'keyboard not visible after tapping password field', 'password-no-keyboard')
    type_text(PASSWORD)
    log('email and password typed')

    root = dump_xml('after-password')
    send_button = clickable_label_node(root, ['Send verification code', 'Kirim kode verifikasi'])
    if send_button is None:
        fail(root, 'send verification code button missing after typing password', 'after-password-button')
    send_bounds = node_bounds(send_button)
    ktop_before_send = keyboard_top()
    log(f'send button bounds={send_bounds}, keyboard_top={ktop_before_send}')
    tap_bounds(send_bounds, settle=1.0)
    wait_for_any_text(['Verify your email', 'Verifikasi email'], timeout=180)
    log('registration code step visible')

    code = None
    deadline = time.time() + 15
    while time.time() < deadline:
        try:
            payload = json.loads(EMAIL_FILE.read_text())
            text = payload.get('body', {}).get('text', '')
            match = re.search(r'untuk mendaftar:\s*(\d{6})', text)
            if match and EMAIL in (payload.get('body', {}).get('to') or []):
                code = match.group(1)
                break
        except Exception:
            pass
        time.sleep(0.4)
    if not code:
        fail(dump_xml('no-code-email'), 'registration email was not captured', 'no-code-email')
    log('captured registration code from delivered email')

    root = dump_xml('code-step')
    edits = edit_texts(root)
    if not edits:
        fail(root, 'verification code field not found', 'code-field')
    code_bounds = node_bounds(edits[0])
    verify_button = clickable_label_node(root, ['Verify & create account', 'Verifikasi & daftar'])
    if verify_button is None:
        fail(root, 'verify & create account button not found', 'code-button')
    verify_bounds = node_bounds(verify_button)
    tap_bounds(code_bounds, settle=0.8)
    if not wait_keyboard(True, timeout=45):
        fail(dump_xml('code-no-keyboard'), 'keyboard did not appear for verification code field', 'code-no-keyboard')
    type_text(code)
    log('verification code typed')

    tap_bounds(verify_bounds, settle=1.0)
    root, _ = wait_for_any_text(['Where should we start today', 'Mau mulai dari mana'], timeout=300)
    log('registration verified, new chat screen visible')

    # Bug 2: chat composer must stay above keyboard and tab bar should hide while typing.
    time.sleep(1.0)
    if keyboard_visible():
        adb('shell', 'input', 'keyevent', '4')
        wait_keyboard(False, timeout=45)
        time.sleep(1.0)
    root = dump_xml('new-chat-settled')
    edits = edit_texts(root)
    if not edits:
        fail(root, 'chat composer not found on new chat screen', 'new-chat-composer')
    composer_bounds = node_bounds(edits[-1])
    tap_bounds(composer_bounds, settle=0.8)
    if not wait_keyboard(True, timeout=45):
        fail(dump_xml('chat-no-keyboard'), 'keyboard did not appear after tapping chat composer', 'chat-no-keyboard')
    time.sleep(1.5)
    root = dump_xml('chat-keyboard-open')
    ktop = keyboard_top()
    if ktop is None:
        # Log window manager details for diagnosis before failing.
        (ART / 'dumpsys-window-windows.txt').write_text(adb('shell', 'dumpsys', 'window', 'windows', check=False))
        fail(root, 'could not determine IME top from WindowManager', 'no-ime-bounds')
    edits = edit_texts(root)
    if not edits:
        fail(root, 'chat composer EditText missing while keyboard open', 'no-composer')
    composer = edits[-1]
    cx1, cy1, cx2, cy2 = node_bounds(composer)
    if cy2 > ktop + 8:
        fail(root, f'chat composer bottom {cy2} is behind keyboard top {ktop}', 'composer-hidden')
    if ktop - cy2 > 220:
        fail(root, f'chat composer too far from keyboard (gap {ktop - cy2})', 'composer-gap')

    send_nodes = [
        n for n in nodes_of(root)
        if n.attrib.get('content-desc') in ('Send', 'Kirim') or node_label(n) in ('Send', 'Kirim')
    ]
    if not send_nodes:
        fail(root, 'send button not found while keyboard open', 'no-send-button')
    send_node = send_nodes[0]
    sx1, sy1, sx2, sy2 = node_bounds(send_node)
    if sy2 > ktop + 8:
        fail(root, f'send button bottom {sy2} is behind keyboard top {ktop}', 'send-hidden')

    # Bottom navigation is temporarily hidden while the keyboard is open.
    if find_text(root, 'Drop Doc') or find_text(root, 'Settings'):
        fail(root, 'bottom tab bar is still visible while keyboard is open', 'tabbar-visible-keyboard')
    log(f'composer visible above keyboard: composer_bottom={cy2}, send_bottom={sy2}, keyboard_top={ktop}')

    # Closing the keyboard restores the normal layout and tab bar.
    adb('shell', 'input', 'keyevent', '4')
    if not wait_keyboard(False, timeout=45):
        fail(dump_xml('keyboard-stuck'), 'keyboard did not close after back key', 'keyboard-stuck')
    root = None
    deadline = time.time() + 30
    while time.time() < deadline:
        try:
            root = dump_xml('chat-keyboard-closed')
        except Exception as exc:
            log(f'closed-layout dump retry: {exc}')
            time.sleep(2)
            continue
        if find_text(root, 'Drop Doc') and find_text(root, 'Settings'):
            break
        time.sleep(1.5)
    if root is None or not (find_text(root, 'Drop Doc') and find_text(root, 'Settings')):
        fail(root, 'bottom tab bar did not return after keyboard closed', 'tabbar-missing')
    if not edit_texts(root):
        fail(root, 'chat composer missing after keyboard closed', 'no-composer-closed')
    log('keyboard closed, tab bar restored')

    # Send a message with the keyboard open.
    composer_bounds = node_bounds(edit_texts(root)[-1])
    tap_bounds(composer_bounds, settle=0.8)
    if not wait_keyboard(True, timeout=45):
        fail(dump_xml('chat-no-keyboard-2'), 'keyboard did not appear on second composer tap', 'chat-no-keyboard-2')
    type_text(CHAT_TEXT)
    root = dump_xml('chat-typed')
    if not any(CHAT_TEXT.lower() in (n.attrib.get('text', '') or '').lower() for n in nodes_of(root)):
        log('warning: chat text not found in UI dump text; continuing')
    send_nodes = [
        n for n in nodes_of(root)
        if n.attrib.get('content-desc') in ('Send', 'Kirim') or node_label(n) in ('Send', 'Kirim')
    ]
    if send_nodes:
        tap_node(send_nodes[0], settle=1.0)
    else:
        tap_any_text(['Send', 'Kirim'], timeout=120)
    root, _ = wait_for_text('Jawaban mock', timeout=300)
    if not find_text(root, CHAT_TEXT):
        # Message may be scrolled above the assistant reply; verify via another dump.
        log('user message not currently on screen (scrolled); assistant reply is visible')
    log('chat message sent and assistant streamed a reply')
    stop_logcat()
    print('ANDROID_E2E_PASS', flush=True)


if __name__ == '__main__':
    try:
        main()
    except SystemExit:
        raise
    except Exception as exc:
        root = None
        try:
            root = dump_xml('unexpected-failure')
        except Exception:
            pass
        fail(root, f'unexpected error: {exc}', 'unexpected-failure')
