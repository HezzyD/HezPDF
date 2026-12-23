#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::atomic::{AtomicU32, Ordering};
    use std::sync::mpsc;
    use std::sync::{Mutex, OnceLock};
    use std::thread;

    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateFontW, CreatePen,
        CreateRoundRectRgn, CreateSolidBrush, DeleteDC, DeleteObject, DrawTextW, EndPaint,
        FillRect, GetStockObject, InvalidateRect, IntersectClipRect, RoundRect, SelectObject,
        SetBkMode, SetTextColor, SetWindowRgn, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX,
        DT_SINGLELINE, DT_VCENTER, FONT_CHARSET, FONT_CLIP_PRECISION, FONT_OUTPUT_PRECISION,
        FONT_QUALITY, HGDIOBJ, NULL_BRUSH, PAINTSTRUCT, PS_SOLID, SRCCOPY, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, GetMessageW,
        GetSystemMetrics, KillTimer, PostMessageW, RegisterClassW, SetLayeredWindowAttributes,
        SetTimer, SetWindowPos, ShowWindow, SystemParametersInfoW, TranslateMessage, CS_HREDRAW,
        CS_VREDRAW, HWND_TOPMOST, LWA_ALPHA, MSG, SM_CXSCREEN, SM_CYSCREEN, SPI_GETWORKAREA,
        SWP_NOACTIVATE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
        WM_APP, WM_ERASEBKGND, WM_PAINT, WM_TIMER, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP, WS_VISIBLE,
    };

    const SPLASH_W: i32 = 360;
    const SPLASH_H: i32 = 110;
    const CORNER_RADIUS: i32 = 14;

    const WM_SPLASH_SHOW: u32 = WM_APP + 1;
    const WM_SPLASH_HIDE: u32 = WM_APP + 2;
    const ANIM_TIMER_ID: usize = 1;
    const ANIM_INTERVAL_MS: u32 = 16;

    const TRACK_LEFT: i32 = 20;
    const TRACK_TOP: i32 = 82;
    const TRACK_RIGHT: i32 = SPLASH_W - 20;
    const TRACK_BOTTOM: i32 = 88;
    const TRACK_W: i32 = TRACK_RIGHT - TRACK_LEFT;
    const PILL_W: i32 = 96;

    static SPLASH_HWND: OnceLock<isize> = OnceLock::new();
    static SPLASH_CONTENT: OnceLock<Mutex<(String, String)>> = OnceLock::new();
    static ANIM_TICK: AtomicU32 = AtomicU32::new(0);

    const fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
        COLORREF((r as u32) | ((g as u32) << 8) | ((b as u32) << 16))
    }

    fn content_store() -> &'static Mutex<(String, String)> {
        SPLASH_CONTENT.get_or_init(|| {
            Mutex::new((
                String::from("Updating HezPDF..."),
                String::from("HezPDF will open automatically..."),
            ))
        })
    }

    unsafe fn centered_splash_origin() -> (i32, i32) {
        let mut work = RECT::default();
        let has_work = SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut work as *mut RECT as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
        .is_ok()
            && work.right > work.left
            && work.bottom > work.top;

        let (left, top, width, height) = if has_work {
            (work.left, work.top, work.right - work.left, work.bottom - work.top)
        } else {
            (0, 0, GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN))
        };

        let x = left + ((width - SPLASH_W) / 2).max(0);
        let y = top + ((height - SPLASH_H) / 2).max(0);
        (x, y)
    }

    fn ensure_splash_hwnd() -> Option<HWND> {
        let raw = *SPLASH_HWND.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<isize>(1);
            let _ = thread::Builder::new()
                .name("hezpdf-update-splash".to_string())
                .spawn(move || unsafe {
                    let hinstance: HINSTANCE = match GetModuleHandleW(None) {
                        Ok(h) => h.into(),
                        Err(_) => {
                            let _ = tx.send(0);
                            return;
                        }
                    };

                    let class_name = w!("HezPdfUpdateSplashClass");
                    let wc = WNDCLASSW {
                        style: CS_HREDRAW | CS_VREDRAW,
                        lpfnWndProc: Some(splash_wnd_proc),
                        hInstance: hinstance,
                        lpszClassName: class_name,
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    let (x, y) = centered_splash_origin();
                    let ex_style =
                        WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_LAYERED | WS_EX_NOACTIVATE;

                    let hwnd = match CreateWindowExW(
                        ex_style,
                        class_name,
                        w!("HezPDF Update"),
                        WS_POPUP | WS_VISIBLE,
                        x,
                        y,
                        SPLASH_W,
                        SPLASH_H,
                        None,
                        None,
                        Some(hinstance),
                        None,
                    ) {
                        Ok(h) => h,
                        Err(_) => {
                            let _ = tx.send(0);
                            return;
                        }
                    };

                    let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 248, LWA_ALPHA);
                    let rgn = CreateRoundRectRgn(
                        0,
                        0,
                        SPLASH_W + 1,
                        SPLASH_H + 1,
                        CORNER_RADIUS,
                        CORNER_RADIUS,
                    );
                    if !rgn.is_invalid() {
                        // Windows takes ownership of `rgn` after SetWindowRgn succeeds.
                        let _ = SetWindowRgn(hwnd, Some(rgn), false);
                    }

                    let _ = tx.send(hwnd.0 as isize);

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                });

            rx.recv().unwrap_or(0)
        });

        if raw == 0 {
            None
        } else {
            Some(HWND(raw as *mut c_void))
        }
    }

    unsafe extern "system" fn splash_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_SPLASH_SHOW => {
                let (x, y) = centered_splash_origin();
                let _ = SetWindowPos(
                    hwnd,
                    Some(HWND_TOPMOST),
                    x,
                    y,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOACTIVATE,
                );
                let _ = SetTimer(Some(hwnd), ANIM_TIMER_ID, ANIM_INTERVAL_MS, None);
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                let _ = InvalidateRect(Some(hwnd), None, false);
                LRESULT(0)
            }
            WM_SPLASH_HIDE => {
                let _ = KillTimer(Some(hwnd), ANIM_TIMER_ID);
                let _ = ShowWindow(hwnd, SW_HIDE);
                LRESULT(0)
            }
            WM_TIMER => {
                if wparam.0 == ANIM_TIMER_ID {
                    ANIM_TICK.fetch_add(1, Ordering::Relaxed);
                    let _ = InvalidateRect(Some(hwnd), None, false);
                }
                LRESULT(0)
            }
            WM_ERASEBKGND => LRESULT(1),
            WM_PAINT => {
                let mut ps = PAINTSTRUCT::default();
                let hdc = BeginPaint(hwnd, &mut ps);
                if !hdc.is_invalid() {
                    let mut client = RECT::default();
                    let _ = GetClientRect(hwnd, &mut client);
                    let w = (client.right - client.left).max(1);
                    let h = (client.bottom - client.top).max(1);

                    let mem_dc = CreateCompatibleDC(Some(hdc));
                    let mem_bmp = CreateCompatibleBitmap(hdc, w, h);
                    let old_bmp = SelectObject(mem_dc, HGDIOBJ(mem_bmp.0));

                    // Card background (#0f172a)
                    let bg_brush = CreateSolidBrush(rgb(15, 23, 42));
                    let _ = FillRect(mem_dc, &client, bg_brush);

                    let _ = SetBkMode(mem_dc, TRANSPARENT);

                    let (title, subtitle) = content_store()
                        .lock()
                        .map(|g| g.clone())
                        .unwrap_or_else(|_| {
                            (
                                String::from("Updating HezPDF..."),
                                String::from("HezPDF will open automatically..."),
                            )
                        });

                    // Title text
                    let title_font = CreateFontW(
                        -16,
                        0,
                        0,
                        0,
                        600,
                        0,
                        0,
                        0,
                        FONT_CHARSET(1),
                        FONT_OUTPUT_PRECISION(0),
                        FONT_CLIP_PRECISION(0),
                        FONT_QUALITY(5),
                        0,
                        w!("Segoe UI"),
                    );
                    let old_font = SelectObject(mem_dc, HGDIOBJ(title_font.0));
                    let _ = SetTextColor(mem_dc, rgb(248, 250, 252));
                    let mut title_rc = RECT {
                        left: 20,
                        top: 18,
                        right: SPLASH_W - 20,
                        bottom: 44,
                    };
                    let mut title_utf16: Vec<u16> = title.encode_utf16().collect();
                    let _ = DrawTextW(
                        mem_dc,
                        &mut title_utf16,
                        &mut title_rc,
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                    );

                    // Subtitle text
                    let sub_font = CreateFontW(
                        -13,
                        0,
                        0,
                        0,
                        400,
                        0,
                        0,
                        0,
                        FONT_CHARSET(1),
                        FONT_OUTPUT_PRECISION(0),
                        FONT_CLIP_PRECISION(0),
                        FONT_QUALITY(5),
                        0,
                        w!("Segoe UI"),
                    );
                    let _ = SelectObject(mem_dc, HGDIOBJ(sub_font.0));
                    let _ = SetTextColor(mem_dc, rgb(148, 163, 184));
                    let mut sub_rc = RECT {
                        left: 20,
                        top: 46,
                        right: SPLASH_W - 20,
                        bottom: 68,
                    };
                    let mut sub_utf16: Vec<u16> = subtitle.encode_utf16().collect();
                    let _ = DrawTextW(
                        mem_dc,
                        &mut sub_utf16,
                        &mut sub_rc,
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                    );

                    // Indeterminate progress track (#1e293b)
                    let track_brush = CreateSolidBrush(rgb(30, 41, 59));
                    let null_pen = GetStockObject(NULL_BRUSH);
                    let track_pen = CreatePen(PS_SOLID, 1, rgb(30, 41, 59));
                    let old_pen = SelectObject(mem_dc, HGDIOBJ(track_pen.0));
                    let old_brush = SelectObject(mem_dc, HGDIOBJ(track_brush.0));
                    let _ = RoundRect(
                        mem_dc,
                        TRACK_LEFT,
                        TRACK_TOP,
                        TRACK_RIGHT,
                        TRACK_BOTTOM,
                        6,
                        6,
                    );

                    // Smooth sliding accent pill (#3b82f6), clipped within the track bounds
                    let tick = ANIM_TICK.load(Ordering::Relaxed);
                    let cycle = (TRACK_W + PILL_W) as u32;
                    let phase = ((tick.wrapping_mul(4)) % cycle) as i32;
                    let pill_left = TRACK_LEFT - PILL_W + phase;
                    let pill_right = pill_left + PILL_W;

                    let _ = IntersectClipRect(mem_dc, TRACK_LEFT, TRACK_TOP, TRACK_RIGHT, TRACK_BOTTOM);
                    let pill_brush = CreateSolidBrush(rgb(59, 130, 246));
                    let pill_pen = CreatePen(PS_SOLID, 1, rgb(59, 130, 246));
                    let _ = SelectObject(mem_dc, HGDIOBJ(pill_pen.0));
                    let _ = SelectObject(mem_dc, HGDIOBJ(pill_brush.0));
                    let _ = RoundRect(
                        mem_dc,
                        pill_left,
                        TRACK_TOP,
                        pill_right,
                        TRACK_BOTTOM,
                        6,
                        6,
                    );

                    // Reset clip before painting outer border
                    let _ = windows::Win32::Graphics::Gdi::SelectClipRgn(mem_dc, None);

                    // Subtle rounded border (#334155)
                    let border_pen = CreatePen(PS_SOLID, 1, rgb(51, 65, 85));
                    let _ = SelectObject(mem_dc, HGDIOBJ(border_pen.0));
                    let _ = SelectObject(mem_dc, null_pen);
                    let _ = RoundRect(
                        mem_dc,
                        0,
                        0,
                        client.right,
                        client.bottom,
                        CORNER_RADIUS,
                        CORNER_RADIUS,
                    );

                    let _ = BitBlt(hdc, 0, 0, w, h, Some(mem_dc), 0, 0, SRCCOPY);

                    // Restore and release GDI objects
                    let _ = SelectObject(mem_dc, old_brush);
                    let _ = SelectObject(mem_dc, old_pen);
                    let _ = SelectObject(mem_dc, old_font);
                    let _ = SelectObject(mem_dc, old_bmp);
                    let _ = DeleteObject(HGDIOBJ(border_pen.0));
                    let _ = DeleteObject(HGDIOBJ(pill_pen.0));
                    let _ = DeleteObject(HGDIOBJ(pill_brush.0));
                    let _ = DeleteObject(HGDIOBJ(track_pen.0));
                    let _ = DeleteObject(HGDIOBJ(track_brush.0));
                    let _ = DeleteObject(HGDIOBJ(sub_font.0));
                    let _ = DeleteObject(HGDIOBJ(title_font.0));
                    let _ = DeleteObject(HGDIOBJ(bg_brush.0));
                    let _ = DeleteObject(HGDIOBJ(mem_bmp.0));
                    let _ = DeleteDC(mem_dc);
                }
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn show_or_update(title: &str, subtitle: &str) {
        if let Ok(mut guard) = content_store().lock() {
            *guard = (title.to_string(), subtitle.to_string());
        }
        if let Some(hwnd) = ensure_splash_hwnd() {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_SPLASH_SHOW, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn hide() {
        if let Some(&raw) = SPLASH_HWND.get() {
            if raw != 0 {
                unsafe {
                    let _ = PostMessageW(
                        Some(HWND(raw as *mut c_void)),
                        WM_SPLASH_HIDE,
                        WPARAM(0),
                        LPARAM(0),
                    );
                }
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    pub fn show_or_update(_title: &str, _subtitle: &str) {}
    pub fn hide() {}
}

pub fn show_or_update(title: &str, subtitle: &str) {
    imp::show_or_update(title, subtitle);
}

pub fn hide() {
    imp::hide();
}
