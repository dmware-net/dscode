#![cfg(windows)]

use dscode_extension_host::IpcManager;
use serde_json::json;
use std::{sync::Arc, time::Duration};
use tokio::{process::Command, sync::mpsc, time::timeout};

#[tokio::test]
#[ignore = "requires built extension-host/dist and Node.js"]
async fn windows_node_document_round_trip() {
    let id = uuid::Uuid::new_v4();
    let incoming = format!(r"\\.\pipe\dscode-in-{id}");
    let outgoing = format!(r"\\.\pipe\dscode-out-{id}");
    let ipc = IpcManager::new();
    let (sender, mut receiver) = mpsc::unbounded_channel();
    ipc.setup_incoming("test", &incoming, Arc::new(move |kind, payload| {
        let sender = sender.clone();
        Box::pin(async move {
            if kind == "ready" || kind == "saved" {
                sender.send(payload).unwrap();
            }
            Ok(json!([]))
        })
    })).await.unwrap();
    let mut node = Command::new("node")
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../extension-host"))
        .env("DSCODE_IPC_URL", &outgoing)
        .env("DSCODE_INCOMING_IPC_URL", &incoming)
        .args(["-e", r#"
            const { ExtensionHostBridge } = require('./dist/bridge');
            const { WorkspaceAPI } = require('./dist/api/workspace');
            const { TextDocumentAPI } = require('./dist/api/textDocument');
            const { TextEditorAPI } = require('./dist/api/textEditor');
            const { LanguagesAPI } = require('./dist/api/languages');
            const bridge = new ExtensionHostBridge();
            bridge.connect().then(async () => {
                const docs = new TextDocumentAPI(bridge);
                const workspace = new WorkspaceAPI(bridge, docs);
                const editors = new TextEditorAPI(bridge, docs);
                const languages = new LanguagesAPI(bridge, docs);
                const range = {start:{line:0,character:0},end:{line:0,character:11}};
                const selector = {scheme:'file', pattern:'**/*.ts'};
                languages.registerCompletionItemProvider({pattern:'**/*.rs'}, {
                    provideCompletionItems: () => [{label:'wrong file'}]
                });
                languages.registerHoverProvider(selector, {
                    provideHover: doc => ({contents:doc.getText(),range})
                });
                languages.registerDefinitionProvider(selector, {
                    provideDefinition: doc => ({uri:doc.fileName,range})
                });
                languages.registerReferenceProvider(selector, {
                    provideReferences: (doc,pos,context) => context.includeDeclaration ? [] : [{uri:doc.fileName,range}]
                });
                languages.registerDocumentSymbolProvider(selector, {
                    provideDocumentSymbols: doc => [{name:doc.getText(),kind:0,range}]
                });
                languages.registerDocumentFormattingEditProvider(selector, {
                    provideDocumentFormattingEdits: (doc,options) => [{range,newText:' '.repeat(options.tabSize)+doc.getText()}]
                });
                languages.registerCompletionItemProvider('typescript', {
                    provideCompletionItems(doc) {
                        return [{label: doc.getText(), detail: editors.getActiveEditor().selection.active.character.toString()}];
                    }
                });
                workspace.onDidSaveTextDocument(doc => bridge.request('saved', {
                    version: doc.version, text: doc.getText(), dirty: doc.isDirty
                }));
                await bridge.request('ready', { ready: true });
            });
        "#])
        .kill_on_drop(true)
        .spawn().unwrap();
    ipc.connect_outgoing("test", &outgoing).await.unwrap();
    assert_eq!(timeout(Duration::from_secs(5), receiver.recv()).await.unwrap(), Some(json!({"ready": true})));
    ipc.request("test", "textDocumentOpened", json!({
        "uri": "example.ts", "languageId": "typescript", "version": 1, "text": "hello", "isDirty": false
    })).await.unwrap();
    ipc.request("test", "textDocumentChanged", json!({
        "uri": "example.ts", "version": 2,
        "contentChanges": [{"rangeOffset": 5, "rangeLength": 0, "text": " world"}]
    })).await.unwrap();
    ipc.request("test", "activeEditorChanged", json!({"uri":"example.ts", "visible":["example.ts"]})).await.unwrap();
    ipc.request("test", "selectionChanged", json!({"uri":"example.ts","selection":{
        "anchor":{"line":0,"character":3},"active":{"line":0,"character":11}
    }})).await.unwrap();
    let result = ipc.request("test", "provideCompletion", json!({
        "document":{"uri":"example.ts"},"languageId":"typescript","position":{"line":0,"character":11}
    })).await.unwrap();
    assert_eq!(result, json!({"items":[{"label":"hello world","detail":"11"}]}));
    let request = json!({
        "document":{"uri":"example.ts"},"languageId":"typescript","position":{"line":0,"character":11},
        "includeDeclaration":false,"options":{"tabSize":2,"insertSpaces":true}
    });
    let range = json!({"start":{"line":0,"character":0},"end":{"line":0,"character":11}});
    let location = json!({"uri":"example.ts","range":range});
    for (method, expected) in [
        ("provideHover", json!({"contents":"hello world","range":range})),
        ("provideDefinition", json!({"definitions":[location]})),
        ("provideReferences", json!({"references":[location]})),
        ("provideDocumentSymbols", json!({"symbols":[{
            "name":"hello world","kind":0,"detail":"","range":range,"selectionRange":range,"children":[]
        }]})),
        ("provideDocumentFormatting", json!({"edits":[{"range":range,"newText":"  hello world"}]})),
    ] {
        let response = timeout(Duration::from_secs(5), ipc.request("test", method, request.clone()))
            .await.unwrap().unwrap();
        assert_eq!(response, expected, "{method}");
    }
    ipc.request("test", "textDocumentSaved", json!({"uri": "example.ts"})).await.unwrap();
    assert_eq!(timeout(Duration::from_secs(5), receiver.recv()).await.unwrap(),
        Some(json!({"version": 2, "text": "hello world", "dirty": false})));
    ipc.disconnect("test").await;
    node.kill().await.unwrap();
}

#[tokio::test]
#[ignore = "requires built extension-host/dist and Node.js"]
async fn installed_extensions_activate_and_edit_live_document() {
    let root = tempfile::tempdir().unwrap();
    let dir = root.path().join("extensions");
    for (name, activation, code) in [
        ("missing", json!({"activationEvents":["onCommand:missing"],"extensionDependencies":["example.absent"]}), ""),
        ("cycle1", json!({"activationEvents":["onCommand:cycle1"],"extensionDependencies":["example.cycle2"]}), ""),
        ("cycle2", json!({"activationEvents":["onCommand:cycle2"],"extensionDependencies":["example.cycle1"]}), ""),
        ("shared", json!({"activationEvents":["onCommand:shared"]}), r#"
          exports.activate = async () => ({ready:true});
        "#),
        ("dependent", json!({"activationEvents":["onCommand:dependent"],"extensionDependencies":["Example.Shared"]}), r#"
          exports.activate = () => {
            if (!require('vscode').extensions.getExtension('example.shared').exports.ready) throw Error('Dependency unavailable');
          };
        "#),
        ("command", json!({"contributes":{"commands":[{"command":"example.lazy","title":"Lazy"}]}}), r#"
          const v = require('vscode');
          exports.activate = async ctx => {
            await Promise.all(['shared','dependent'].map(name => v.extensions.getExtension('example.' + name).activate()));
            ctx.subscriptions.push(v.commands.registerCommand('example.lazy', text => text.toUpperCase()));
          };
        "#),
        ("library", json!({"activationEvents":["onCommand:example.library"]}), r#"
          let calls = 0;
          exports.activate = async () => ({ count: ++calls });
        "#),
        ("language", json!({"contributes":{"languages":[{"id":"example"}]}}), r#"
          const v = require('vscode');
          exports.activate = async ctx => {
            const lib = v.extensions.getExtension('Example.Library');
            if (lib.isActive || lib.exports !== undefined) throw Error('Expected lazy dependency');
            const [a,b] = await Promise.all([lib.activate(),lib.activate()]);
            if (!lib.isActive || a !== b || a.count !== 1) throw Error('Duplicate dependency');
            const selector = {language:'example',scheme:'file',pattern:'**/*.ex'};
            const range = new v.Range(0,5,0,0);
            const edit = (doc,text) => {
              const change = new v.WorkspaceEdit();
              change.replace(doc.uri, range, text);
              return change;
            };
            const loc = doc => new v.Location(doc.uri, range);
            ctx.subscriptions.push(
              v.languages.registerRenameProvider(selector, {
                prepareRename: doc => ({range,placeholder:doc.getText(range)}),
                provideRenameEdits: (doc,pos,name) => edit(doc,name)
              }),
              v.languages.registerCodeActionsProvider(selector, {
                provideCodeActions(doc,r,context) {
                  if (!context.only.contains(v.CodeActionKind.QuickFix)) return [];
                  const fix = new v.CodeAction('Fix',v.CodeActionKind.QuickFix);
                  fix.edit = edit(doc,'fixed');
                  return [fix];
                }
              }),
              v.languages.registerCompletionItemProvider(selector, {
                provideCompletionItems(doc) {
                  return new v.CompletionList([new v.CompletionItem(ctx.extension.id+':'+doc.getText())]);
                }
              }),
              v.languages.registerSignatureHelpProvider(selector, {
                provideSignatureHelp(doc,pos,token,context) {
                  const help = new v.SignatureHelp();
                  help.signatures.push(new v.SignatureInformation(doc.getText()+context.triggerCharacter));
                  return help;
                }
              },'('),
              v.languages.registerDocumentHighlightProvider(selector, {
                provideDocumentHighlights: () => [new v.DocumentHighlight(range,v.DocumentHighlightKind.Write)]
              }),
              v.languages.registerFoldingRangeProvider(selector, {
                provideFoldingRanges: () => [new v.FoldingRange(0,1)]
              }),
              v.languages.registerSelectionRangeProvider(selector, {
                provideSelectionRanges: () => [new v.SelectionRange(range)]
              }),
              v.languages.registerDocumentRangeFormattingEditProvider(selector, {
                provideDocumentRangeFormattingEdits: (doc,r) => [v.TextEdit.replace(r,doc.getText(r).toUpperCase())]
              }),
              v.languages.registerOnTypeFormattingEditProvider(selector, {
                provideOnTypeFormattingEdits: (doc,p,ch) => [v.TextEdit.insert(p,ch)]
              },';'),
              v.languages.registerImplementationProvider(selector,{provideImplementation:loc}),
              v.languages.registerDeclarationProvider(selector,{provideDeclaration:loc}),
              v.languages.registerTypeDefinitionProvider(selector,{provideTypeDefinition:loc}),
              v.commands.registerTextEditorCommand('example.replace',(editor,builder,arg) => {
                if (editor.selection.isEmpty) throw Error('Expected a selection');
                builder.replace(editor.selection,arg);
              })
            );
          };
        "#),
    ] {
        let folder = dir.join(name);
        std::fs::create_dir_all(&folder).unwrap();
        let mut manifest = json!({"publisher":"example","name":name,"version":"1.0.0","main":"index.js"});
        manifest.as_object_mut().unwrap().extend(activation.as_object().unwrap().clone());
        std::fs::write(folder.join("package.json"), manifest.to_string()).unwrap();
        std::fs::write(folder.join("index.js"), code).unwrap();
    }
    let id = uuid::Uuid::new_v4();
    let incoming = format!(r"\\.\pipe\dscode-in-{id}");
    let outgoing = format!(r"\\.\pipe\dscode-out-{id}");
    let ipc = IpcManager::new();
    let (tx, mut rx) = mpsc::unbounded_channel();
    ipc.setup_incoming("host", &incoming, Arc::new(move |kind, payload| {
        let tx = tx.clone();
        let dir = dir.clone();
        Box::pin(async move {
            match kind.as_str() {
                "get-extensions-dir" => return Ok(json!(dir)),
                "get-extension-storage" => return Ok(json!({"workspace":dir,"global":dir,"logs":dir})),
                "extension-host-ready" | "applyEdits" | "registerSignatureHelpProvider" => {
                    tx.send(payload).unwrap();
                }
                _ => {}
            }
            Ok(json!({"success":true}))
        })
    })).await.unwrap();
    let mut node = Command::new("node")
        .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/../extension-host"))
        .env("DSCODE_IPC_URL", &outgoing)
        .env("DSCODE_INCOMING_IPC_URL", &incoming)
        .arg("dist/main.js")
        .kill_on_drop(true).spawn().unwrap();
    ipc.connect_outgoing("host", &outgoing).await.unwrap();
    timeout(Duration::from_secs(15), async {
        assert_eq!(rx.recv().await.unwrap()["ready"], true);
        let before = ipc.request("host","list-extensions",json!({})).await.unwrap();
        let installed = before["extensions"].as_array().unwrap();
        assert_eq!(installed.len(), 8);
        assert!(installed.iter().all(|ext| ext["isActive"] == false));
        for (name, reason) in [("missing", "Missing dependency"), ("cycle1", "Circular extension dependency")] {
            let result = ipc.request("host", "activate-extension", json!({"extensionId":format!("example.{name}")})).await.unwrap();
            assert_eq!(result["success"], false);
            assert!(result["error"].as_str().unwrap().contains(reason), "{result}");
        }
        let lazy = ipc.request("host","executeCommand",json!({
            "command":"example.lazy","args":["lazy"]
        })).await.unwrap();
        assert_eq!(lazy["result"], "LAZY");
        let uri = "file.ex";
        ipc.request("host","textDocumentOpened",json!({
            "uri":uri,"languageId":"example","version":3,"text":"draft\n","isDirty":true
        })).await.unwrap();
        ipc.request("host","activeEditorChanged",json!({"uri":uri,"visible":[uri]})).await.unwrap();
        ipc.request("host","trigger-on-language",json!({"languageId":"example"})).await.unwrap();
        let registration = rx.recv().await.unwrap();
        assert_eq!(registration["selector"][0]["pattern"], "**/*.ex");
        assert_eq!(registration["triggerCharacters"], json!(["("]));
        let range = json!({"start":{"line":0,"character":0},"end":{"line":0,"character":5}});
        let payload = json!({"languageId":"example","document":{"uri":uri},"position":range["end"],
            "range":range,"positions":[range["end"]],"newName":"renamed","only":"quickfix",
            "ch":";"});
        for (method, pointer, expected) in [
            ("provideCompletion","/items/0/label",json!("example.language:draft\n")),
            ("prepareRename","/placeholder",json!("draft")),
            ("provideRename","/edits/0/1/0/newText",json!("renamed")),
            ("provideCodeActions","/actions/0/edit/0/1/0/newText",json!("fixed")),
            ("provideSignatureHelp","/signatures/0/label",json!("draft\n(")),
            ("provideDocumentHighlights","/0/kind",json!(2)),
            ("provideFoldingRanges","/0/end",json!(1)),
            ("provideSelectionRanges","/0/range",range.clone()),
            ("provideOnTypeFormatting","/0/newText",json!(";")),
            ("provideRangeFormatting","/0/newText",json!("DRAFT")),
            ("provideDeclaration","/0/range",range.clone()),
            ("provideTypeDefinition","/0/range",range.clone()),
            ("provideImplementation","/0/range",range.clone()),
        ] {
            let mut request = payload.clone();
            if method == "provideSignatureHelp" {
                request["context"] = json!({"triggerCharacter":"("});
            }
            let result = ipc.request("host",method,request).await.unwrap();
            assert_eq!(result.pointer(pointer),Some(&expected),"{method}: {result}");
        }
        ipc.request("host","selectionChanged",json!({"uri":uri,"selection":{
            "anchor":range["start"],"active":range["end"]
        }})).await.unwrap();
        let result = ipc.request("host","executeCommand",json!({
            "command":"example.replace","args":["updated"]
        })).await.unwrap();
        assert_eq!(result["success"],true,"{result}");
        let edit = rx.recv().await.unwrap();
        assert_eq!(edit["version"],3);
        assert_eq!(edit["edits"],json!([{"range":range,"newText":"updated"}]));
        ipc.request("host","deactivate-extension",json!({"extensionId":"example.language"})).await.unwrap();
        let disposed = ipc.request("host","provideCompletion",payload).await.unwrap();
        assert_eq!(disposed["items"], json!([]));
    }).await.unwrap();
    node.kill().await.unwrap();
    ipc.disconnect("host").await;
}
