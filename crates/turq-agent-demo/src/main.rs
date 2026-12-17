#![forbid(unsafe_code)]
#![deny(missing_docs)]
//! CLI binary entrypoint for `turq-agent-demo`.

use turq_agent_demo::{run_demo_flow, DemoConfig, DemoError};

#[tokio::main]
async fn main() {
    let cfg =
        match DemoConfig::from_args_and_env(std::env::args().skip(1), |k| std::env::var(k).ok()) {
            Ok(c) => c,
            Err(DemoError::UnknownArg(arg)) => {
                eprintln!("error: unknown argument: {arg}");
                std::process::exit(2);
            }
            Err(err) => {
                eprintln!("error: {err}");
                std::process::exit(1);
            }
        };

    let mut stdout = std::io::stdout();
    if let Err(err) = run_demo_flow(&cfg, &mut stdout).await {
        eprintln!("turq-agent-demo failed: {err}");
        std::process::exit(1);
    }
}
