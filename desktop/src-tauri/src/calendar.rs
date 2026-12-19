use std::ffi::{c_char, CStr, CString};
use std::io::Write;

extern "C" {
    fn ac_read_calendar(query: *const c_char) -> *mut c_char;
    fn ac_free_calendar(result: *mut c_char);
}

// EventKit runs in the signed app, on the supervisor worker, never the UI thread.
// The service uses its inherited pipes only. No desktop IPC capability is added.
pub fn respond(request: &str, output: &mut impl Write) {
    let Some((id, query)) = request.split_once(':') else {
        return;
    };
    if id.parse::<u64>().is_err() || query.len() > 64 * 1024 {
        return;
    }
    let Ok(input) = CString::new(query) else {
        return;
    };
    // SAFETY: the query lives through this synchronous call. The bridge returns
    // either null or an owned NUL-terminated UTF-8 buffer released exactly once.
    unsafe {
        let data = ac_read_calendar(input.as_ptr());
        if data.is_null() {
            let _ = writeln!(output, "{id}:null");
        } else {
            let result = CStr::from_ptr(data).to_string_lossy();
            let _ = writeln!(output, "{id}:{result}");
            ac_free_calendar(data);
        }
    }
}
