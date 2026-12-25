use dscode_dap::{DebugAdapterPool, DebugManager, SourceBreakpoint};
use serde_json::json;

#[tokio::test]
#[ignore = "requires Node.js"]
async fn launch_waits_for_configuration_and_routes_events() {
    let pool = DebugAdapterPool::new();
    let script = r#"
        let data = Buffer.alloc(0), seq = 0, launch, configured = false;
        function send(payload) {
            const text = JSON.stringify({...payload, seq: ++seq});
            process.stdout.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
        }
        function reply(request, body) {
            send({type:'response', request_seq:request.seq, success:true, command:request.command, body});
        }
        process.stdin.on('data', chunk => {
            data = Buffer.concat([data, chunk]);
            while (data.includes('\r\n\r\n')) {
                const boundary = data.indexOf('\r\n\r\n');
                const end = boundary + 4 + Number(data.subarray(0,boundary).toString().split(':')[1]);
                if (data.length < end) return;
                const request = JSON.parse(data.subarray(boundary+4,end));
                data = data.subarray(end);
                switch (request.command) {
                    case 'initialize': reply(request, {supportsConfigurationDoneRequest:true}); break;
                    case 'launch': launch = request; send({type:'event',event:'initialized'}); break;
                    case 'setBreakpoints':
                        configured = request.arguments.breakpoints[0].line === 8;
                        reply(request, {breakpoints:[]}); break;
                    case 'configurationDone':
                        if (!configured) process.exit(2);
                        reply(request, {}); reply(launch, {});
                        send({type:'event',event:'stopped',body:{threadId:42}}); break;
                    case 'evaluate': reply(request, {result:'hello 🌍'}); break;
                    default: process.exit(3);
                }
            }
        });
    "#;
    pool.register_adapter("mock".into(), "node".into(), vec!["-e".into(), script.into()]).await;
    let manager = DebugManager::new();
    let id = manager.create_session("test".into(), "mock".into()).unwrap();
    let adapter = pool.create_session(manager.get_session(&id).unwrap()).await.unwrap();
    let mut events = adapter.subscribe();
    adapter.initialize().await.unwrap();
    let point: SourceBreakpoint = serde_json::from_value(json!({"line":8})).unwrap();
    adapter.launch_configured(json!({}), [("test.js".into(), vec![point])].into()).await.unwrap();
    assert_eq!(events.recv().await.unwrap()["event"], "initialized");
    assert_eq!(events.recv().await.unwrap()["event"], "stopped");
    assert_eq!(adapter.thread_id(), 42);
    assert_eq!(adapter.inspect("evaluate", json!({})).await.unwrap()["result"], "hello 🌍");
    pool.stop_session(&id).await.unwrap();
}
