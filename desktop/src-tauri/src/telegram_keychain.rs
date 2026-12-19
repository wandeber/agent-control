use std::ffi::{c_char, CStr, CString};
use std::io::Write;

extern "C" {
    fn ac_telegram_registration(input: *const c_char) -> *mut c_char;
    fn ac_free_telegram_registration(result: *mut c_char);
}

pub fn respond(request: &str, output: &mut impl Write) {
    let Some((id, query)) = request.split_once(':') else {
        return;
    };
    if id.parse::<u64>().is_err() || query.len() > 512 {
        return;
    }
    let Ok(input) = CString::new(query) else {
        return;
    };
    // Both ends of the pipe belong to this app. The result is never written to a log.
    unsafe {
        let data = ac_telegram_registration(input.as_ptr());
        if data.is_null() {
            let _ = writeln!(output, "{id}:null");
        } else {
            let result = CStr::from_ptr(data).to_string_lossy();
            let _ = writeln!(output, "{id}:{result}");
            ac_free_telegram_registration(data);
        }
    }
}
