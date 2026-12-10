#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::sync::mpsc;
    use std::sync::{Mutex, OnceLock};
    use std::thread;

    use windows::core::w;
    use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        BeginPaint, CreateFontW, CreatePen, CreateRoundRectRgn, CreateSolidBrush, DeleteObject,
        DrawTextW, EndPaint, FillRect, GetStockObject, InvalidateRect, RoundRect, SelectObject,
        SetBkMode, SetTextColor, SetWindowRgn, DT_END_ELLIPSIS, DT_LEFT, DT_NOPREFIX, DT_RIGHT,
        DT_SINGLELINE, DT_VCENTER, FONT_CHARSET, FONT_CLIP_PRECISION, FONT_OUTPUT_PRECISION,
        FONT_QUALITY, HGDIOBJ, NULL_BRUSH, PAINTSTRUCT, PS_SOLID, TRANSPARENT,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetClientRect, GetCursorPos,
        GetMessageW, KillTimer, PostMessageW, RegisterClassW, SetLayeredWindowAttributes,
        SetTimer, SetWindowPos, ShowWindow, TranslateMessage, CS_HREDRAW, CS_VREDRAW,
        HWND_TOPMOST, LWA_ALPHA, MSG, SWP_NOACTIVATE, SWP_NOSIZE, SW_HIDE, SW_SHOWNOACTIVATE,
        WM_APP, WM_ERASEBKGND, WM_PAINT, WM_TIMER, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
        WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const GHOST_W: i32 = 248;
    const GHOST_H: i32 = 58;
    const HEADER_H: i32 = 24;
    const CORNER_RADIUS: i32 = 12;
    const CURSOR_OFFSET_X: i32 = -40;
    const CURSOR_OFFSET_Y: i32 = 16;

    const WM_GHOST_SHOW: u32 = WM_APP + 1;
    const WM_GHOST_HIDE: u32 = WM_APP + 2;
    const FOLLOW_TIMER_ID: usize = 1;
    const FOLLOW_INTERVAL_MS: u32 = 16;

    static GHOST_HWND: OnceLock<isize> = OnceLock::new();
    static GHOST_FILENAME: OnceLock<Mutex<String>> = OnceLock::new();

    const fn rgb(r: u8, g: u8, b: u8) -> COLORREF {
        COLORREF((r as u32) | ((g as u32) << 8) | ((b as u32) << 16))
    }

    fn filename_store() -> &'static Mutex<String> {
        GHOST_FILENAME.get_or_init(|| Mutex::new(String::from("Document.pdf")))
    }

    fn ensure_ghost_hwnd() -> Option<HWND> {
        let raw = *GHOST_HWND.get_or_init(|| {
            let (tx, rx) = mpsc::sync_channel::<isize>(1);
            let _ = thread::Builder::new()
                .name("hezpdf-tab-ghost".to_string())
                .spawn(move || unsafe {
                    let hinstance: HINSTANCE = match GetModuleHandleW(None) {
                        Ok(h) => h.into(),
                        Err(_) => {
                            let _ = tx.send(0);
                            return;
                        }
                    };

                    let class_name = w!("HezPdfTabDetachGhostClass");
                    let wc = WNDCLASSW {
                        style: CS_HREDRAW | CS_VREDRAW,
                        lpfnWndProc: Some(ghost_wnd_proc),
                        hInstance: hinstance,
                        lpszClassName: class_name,
                        ..Default::default()
                    };
                    let _ = RegisterClassW(&wc);

                    let ex_style = WS_EX_LAYERED
                        | WS_EX_TRANSPARENT
                        | WS_EX_TOPMOST
                        | WS_EX_TOOLWINDOW
                        | WS_EX_NOACTIVATE;

                    let hwnd = match CreateWindowExW(
                        ex_style,
                        class_name,
                        w!(""),
                        WS_POPUP,
                        0,
                        0,
                        GHOST_W,
                        GHOST_H,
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

                    let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 235, LWA_ALPHA);
                    let rgn = CreateRoundRectRgn(
                        0,
                        0,
                        GHOST_W + 1,
                        GHOST_H + 1,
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

    unsafe fn reposition_to_cursor(hwnd: HWND) {
        let mut pt = POINT::default();
        if GetCursorPos(&mut pt).is_ok() {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                pt.x + CURSOR_OFFSET_X,
                pt.y + CURSOR_OFFSET_Y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }

    unsafe extern "system" fn ghost_wnd_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_GHOST_SHOW => {
                reposition_to_cursor(hwnd);
                let _ = InvalidateRect(Some(hwnd), None, false);
                let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
                let _ = SetTimer(Some(hwnd), FOLLOW_TIMER_ID, FOLLOW_INTERVAL_MS, None);
                LRESULT(0)
            }
            WM_GHOST_HIDE => {
                let _ = KillTimer(Some(hwnd), FOLLOW_TIMER_ID);
                let _ = ShowWindow(hwnd, SW_HIDE);
                LRESULT(0)
            }
            WM_TIMER => {
                if wparam.0 == FOLLOW_TIMER_ID {
                    reposition_to_cursor(hwnd);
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

                    let header_rect = RECT {
                        left: 0,
                        top: 0,
                        right: client.right,
                        bottom: HEADER_H,
                    };
                    let body_rect = RECT {
                        left: 0,
                        top: HEADER_H,
                        right: client.right,
                        bottom: client.bottom,
                    };

                    // Fill dark slate header and clean light body
                    let header_brush = CreateSolidBrush(rgb(15, 23, 42));
                    let body_brush = CreateSolidBrush(rgb(248, 250, 252));
                    let _ = FillRect(hdc, &header_rect, header_brush);
                    let _ = FillRect(hdc, &body_rect, body_brush);

                    let _ = SetBkMode(hdc, TRANSPARENT);

                    // Header left: "HezPDF"
                    let brand_font = CreateFontW(
                        -13,
                        0,
                        0,
                        0,
                        700,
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
                    let old_font = SelectObject(hdc, HGDIOBJ(brand_font.0));
                    let _ = SetTextColor(hdc, rgb(248, 250, 252));
                    let mut brand_rc = RECT {
                        left: 10,
                        top: 0,
                        right: client.right - 88,
                        bottom: HEADER_H,
                    };
                    let mut brand_txt: Vec<u16> = "HezPDF".encode_utf16().collect();
                    let _ = DrawTextW(
                        hdc,
                        &mut brand_txt,
                        &mut brand_rc,
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
                    );

                    // Header right: "New Window"
                    let sub_font = CreateFontW(
                        -11,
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
                    let _ = SelectObject(hdc, HGDIOBJ(sub_font.0));
                    let _ = SetTextColor(hdc, rgb(147, 197, 253));
                    let mut sub_rc = RECT {
                        left: client.right - 92,
                        top: 0,
                        right: client.right - 10,
                        bottom: HEADER_H,
                    };
                    let mut sub_txt: Vec<u16> = "New Window".encode_utf16().collect();
                    let _ = DrawTextW(
                        hdc,
                        &mut sub_txt,
                        &mut sub_rc,
                        DT_RIGHT | DT_VCENTER | DT_SINGLELINE | DT_NOPREFIX,
                    );

                    // Body: truncated filename
                    let file_font = CreateFontW(
                        -13,
                        0,
                        0,
                        0,
                        500,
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
                    let _ = SelectObject(hdc, HGDIOBJ(file_font.0));
                    let _ = SetTextColor(hdc, rgb(15, 23, 42));
                    let file_name = filename_store()
                        .lock()
                        .map(|s| s.clone())
                        .unwrap_or_else(|_| String::from("Document.pdf"));
                    let mut file_rc = RECT {
                        left: 10,
                        top: HEADER_H,
                        right: client.right - 10,
                        bottom: client.bottom,
                    };
                    let mut file_txt: Vec<u16> = file_name.encode_utf16().collect();
                    let _ = DrawTextW(
                        hdc,
                        &mut file_txt,
                        &mut file_rc,
                        DT_LEFT | DT_VCENTER | DT_SINGLELINE | DT_END_ELLIPSIS | DT_NOPREFIX,
                    );

                    // Crisp rounded accent border
                    let border_pen = CreatePen(PS_SOLID, 1, rgb(59, 130, 246));
                    let old_pen = SelectObject(hdc, HGDIOBJ(border_pen.0));
                    let old_brush = SelectObject(hdc, GetStockObject(NULL_BRUSH));
                    let _ = RoundRect(
                        hdc,
                        0,
                        0,
                        client.right,
                        client.bottom,
                        CORNER_RADIUS,
                        CORNER_RADIUS,
                    );

                    // Restore and release GDI objects
                    let _ = SelectObject(hdc, old_brush);
                    let _ = SelectObject(hdc, old_pen);
                    let _ = SelectObject(hdc, old_font);
                    let _ = DeleteObject(HGDIOBJ(border_pen.0));
                    let _ = DeleteObject(HGDIOBJ(file_font.0));
                    let _ = DeleteObject(HGDIOBJ(sub_font.0));
                    let _ = DeleteObject(HGDIOBJ(brand_font.0));
                    let _ = DeleteObject(HGDIOBJ(body_brush.0));
                    let _ = DeleteObject(HGDIOBJ(header_brush.0));
                }
                let _ = EndPaint(hwnd, &ps);
                LRESULT(0)
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    pub fn show(file_name: String) {
        if let Ok(mut guard) = filename_store().lock() {
            *guard = if file_name.trim().is_empty() {
                String::from("Document.pdf")
            } else {
                file_name
            };
        }
        if let Some(hwnd) = ensure_ghost_hwnd() {
            unsafe {
                let _ = PostMessageW(Some(hwnd), WM_GHOST_SHOW, WPARAM(0), LPARAM(0));
            }
        }
    }

    pub fn hide() {
        if let Some(&raw) = GHOST_HWND.get() {
            if raw != 0 {
                unsafe {
                    let _ = PostMessageW(
                        Some(HWND(raw as *mut c_void)),
                        WM_GHOST_HIDE,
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
    pub fn show(_file_name: String) {}
    pub fn hide() {}
}

pub fn show_tab_detach_ghost(file_name: String) {
    imp::show(file_name);
}

pub fn hide_tab_detach_ghost() {
    imp::hide();
}