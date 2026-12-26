use std::io::{self, BufRead, Write};

fn main() -> io::Result<()> {
    let mut out = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        writeln!(out, "{}", edoc_iroh::request(&line?))?;
        out.flush()?;
    }
    Ok(())
}
