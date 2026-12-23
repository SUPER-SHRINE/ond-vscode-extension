const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { assertExpectedDiagnostic } = require('./diagnostics.cjs');
const { supportsCompatibility,usesOnd060Fixture } = require('./compatibility.cjs');
const root = process.env.OND_TEST_ROOT;
assert(root, 'OND_TEST_ROOT is required');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 20000) { const result = await fn(); if (result) return result; await wait(200); }
  throw new Error(`Timed out: ${label}`);
}
exports.run = async () => {
  const results = { vscode: vscode.version, run: process.env.OND_HOST_RUN || '1', tests: [], trusted: vscode.workspace.isTrusted };
  const record = (name, value) => { results.tests.push({name, value}); console.log('OND_HOST_TEST',name,JSON.stringify(value)); };
  const uri = vscode.Uri.file(path.join(root,'project/main.ond'));
  const original = fs.readFileSync(uri.fsPath,'utf8');
  let doc;
  try {
    assert(vscode.workspace.isTrusted, 'Generated fixture must have been trusted through the normal editor dialog');
    const ext = vscode.extensions.getExtension('super-shrine.ond-vscode-ext');
    assert(ext,'Installed extension must be discoverable');
    assert.equal(ext.packageJSON.version,process.env.OND_EXPECTED_EXTENSION_VERSION);
    const binary = path.join(ext.extensionPath,'server',process.platform === 'win32' ? 'ond-lsp.exe' : 'ond-lsp');
    assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(binary)).digest('hex'), process.env.OND_EXPECTED_LSP_SHA256);
    record('installed_lsp_sha256',process.env.OND_EXPECTED_LSP_SHA256);
    const installedRelative = path.relative(path.join(root,'extensions'),ext.extensionPath);
    assert(!installedRelative.startsWith('..') && !path.isAbsolute(installedRelative),'Test must use installed VSIX, not source checkout');
    record('installed_vsix',ext.extensionPath);
    doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc);
    await ext.activate(); assert(ext.isActive); assert.equal(doc.languageId,'ond');
    record('activation',true);
    const symbols = await until(async()=>{
      const s=await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider',uri);return s?.length?s:null;
    },'document symbols');
    record('document_symbols',symbols.map(s=>s.name));
    await wait(1500);
    assert.equal(vscode.languages.getDiagnostics(uri).filter(d=>d.severity===vscode.DiagnosticSeverity.Error).length,0);
    record('healthy_file_errors',0);
    const line=original.split('\n').findIndex(l=>l.includes('sumTo(10'));
    const column=original.split('\n')[line].indexOf('sumTo');
    const completions=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',uri,new vscode.Position(line,column+3));
    const labels=completions?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
    assert(labels.includes('sumTo'),'sumTo completion missing');record('completion_sumTo',true);
    if(supportsCompatibility(process.env.OND_EXPECTED_LSP_VERSION)) {
      const ond060=usesOnd060Fixture(process.env.OND_EXPECTED_LSP_VERSION);
      const compatUri=vscode.Uri.file(path.join(root,'project/compatibility.ond'));
      const compatDoc=await vscode.workspace.openTextDocument(compatUri);
      await vscode.window.showTextDocument(compatDoc);
      const compatSymbols=await until(async()=>{
        const items=await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider',compatUri);
        const flatten=nodes=>(nodes||[]).flatMap(item=>[item,...flatten(item.children)]);
        const names=flatten(items).map(item=>item.name);
        const expectedSymbols=ond060?['asm','UseImports']:['interface','asm','UseImports'];
        return expectedSymbols.every(name=>names.includes(name))?names:null;
      },'compatibility symbols');
      await until(()=>vscode.languages.getDiagnostics(compatUri).filter(d=>d.severity===0).length===0,'compatibility diagnostics');
      record(ond060?'ond_060_compatibility':'ond_040_compatibility',{symbols:compatSymbols,errors:0});
      const asmText=compatDoc.getText();
      const asmOffset=asmText.indexOf('r1 <- value')+'r1 <- '.length;
      const asmCompletions=await until(async()=>{
        const result=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',compatUri,compatDoc.positionAt(asmOffset));
        const labels=result?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
        return labels.includes('value')?labels:null;
      },'inline assembly input expression completion');
      record('asm_header_uses_ond_completion',asmCompletions.includes('value'));
      assert.equal(vscode.languages.getDiagnostics(compatUri).filter(d=>d.severity===0).length,0,'compatibility assembly fixture should parse');
      const compatText=compatDoc.getText();
      const completionOffset=compatText.indexOf('math.Add')+'math.'.length;
      const importedCompletions=await until(async()=>{
        const result=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',compatUri,compatDoc.positionAt(completionOffset));
        const labels=result?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
        return labels.includes('Add')?labels:null;
      },'qualified internal import completion');
      record('completion_qualified_import',importedCompletions.includes('Add'));
      const locationPaths=async offset=>{
        const locations=await vscode.commands.executeCommand('vscode.executeDefinitionProvider',compatUri,compatDoc.positionAt(offset));
        return (locations||[]).map(location=>location.targetUri?.fsPath||location.uri?.fsPath).filter(Boolean);
      };
      const addOffset=compatText.indexOf('math.Add')+'math.'.length;
      const internalTargets=await until(async()=>{
        const paths=await locationPaths(addOffset);
        return paths.some(file=>file.endsWith(path.join('math','math.ond')))?paths:null;
      },'qualified internal import definition');
      const sharedOffset=compatText.indexOf('shared.SharedFunction')+'shared.'.length;
      const dependencyTargets=await until(async()=>{
        const paths=await locationPaths(sharedOffset);
        return paths.some(file=>file.endsWith(path.join('library','shared.ond')))?paths:null;
      },'library root import definition');
      record('definition_qualified_imports',{internal:internalTargets,dependency:dependencyTargets});
      const editCompat=async text=>{
        const change=new vscode.WorkspaceEdit();change.replace(compatUri,new vscode.Range(compatDoc.positionAt(0),compatDoc.positionAt(compatDoc.getText().length)),text);
        assert(await vscode.workspace.applyEdit(change));await compatDoc.save();
      };
      try {
        const unqualifiedCompatText=compatText.replace('"hostapp/math"','"math"');
        assert.notEqual(unqualifiedCompatText,compatText);
        await editCompat(unqualifiedCompatText);
        await wait(1500);
        await until(()=>vscode.languages.getDiagnostics(compatUri).some(d=>d.severity===0),'unqualified internal import diagnostic');
        record('unqualified_internal_import_rejected',true);
        await editCompat(compatText);
        await wait(1500);
        await until(()=>vscode.languages.getDiagnostics(compatUri).filter(d=>d.severity===0).length===0,'unqualified internal import cleared');
        record('unqualified_internal_import_cleared',true);
        const invalidCompat=ond060
          ? compatText.replace('func UseImports','func interface() {}\nfunc UseImports')
          : compatText.replace('func interface() {}','type Legacy interface {}');
        await editCompat(invalidCompat);
        await wait(1500);
        await until(()=>vscode.languages.getDiagnostics(compatUri).some(d=>d.severity===0),ond060?'reserved interface identifier diagnostic':'obsolete interface declaration diagnostic');
        record(ond060?'reserved_interface_identifier_rejected':'obsolete_interface_declaration_rejected',true);
        await editCompat(compatText);
        await wait(1500);
        await until(()=>vscode.languages.getDiagnostics(compatUri).filter(d=>d.severity===0).length===0,ond060?'reserved interface identifier cleared':'obsolete interface declaration cleared');
        record(ond060?'reserved_interface_identifier_cleared':'obsolete_interface_declaration_cleared',true);
      } finally {
        if(compatDoc.getText()!==compatText)await editCompat(compatText);
      }
      const mainLabels=await until(async()=>{
        const result=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',uri,new vscode.Position(original.split('\n').findIndex(l=>l.includes('var answer')),4));
        const labels=result?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
        return ['TestOnlyHelper','TestOnlyType','TestOnlyValue','SuffixOnlyHelper'].every(name=>labels.includes(name))?labels:null;
      },'ordinary source completion includes test-named files');
      for(const expected of ['TestOnlyHelper','TestOnlyType','TestOnlyValue','SuffixOnlyHelper'])assert(mainLabels.includes(expected),`ordinary source completion missing ${expected}`);
      record('completion_all_source_files_visible',true);
      const testUri=vscode.Uri.file(path.join(root,'project/test.ond'));
      const testDoc=await vscode.workspace.openTextDocument(testUri);
      await vscode.window.showTextDocument(testDoc);
      const testSource=testDoc.getText(),testLine=testSource.split('\n').findIndex(l=>l.includes('TestOnlyHelper() }'));
      const testColumn=testSource.split('\n')[testLine].indexOf('TestOnlyHelper');
      const testLabels=await until(async()=>{
        const result=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',testUri,new vscode.Position(testLine,testColumn));
        const labels=result?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
        return ['sumTo','TestOnlyHelper','TestOnlyType','TestOnlyValue','SuffixOnlyHelper'].every(name=>labels.includes(name))?labels:null;
      },'test-named source completion');
      for(const expected of ['sumTo','TestOnlyHelper','TestOnlyType','TestOnlyValue','SuffixOnlyHelper'])assert(testLabels.includes(expected),`source completion missing ${expected}`);
      record('completion_test_named_source',true);
      const rolesUri=vscode.Uri.file(path.join(root,'project/roles.ond'));
      const rolesDoc=await vscode.workspace.openTextDocument(rolesUri);
      await vscode.window.showTextDocument(rolesDoc);
      const roleText=rolesDoc.getText();
      const completionLabels=async(offset,label,required)=>await until(async()=>{
        const result=await vscode.commands.executeCommand('vscode.executeCompletionItemProvider',rolesUri,rolesDoc.positionAt(offset));
        const labels=result?.items.map(i=>typeof i.label==='string'?i.label:i.label.label)||[];
        return required.every(item=>labels.includes(item))?labels:null;
      },label);
      const debugOffset=roleText.indexOf('        \n')+'        '.length;
      const debugLabels=await completionLabels(debugOffset,'Debug role-context completion',['CommonCandidate','DebugCandidate']);
      assert(!debugLabels.includes('ReleaseCandidate'));
      const releaseStart=roleText.indexOf('role Release');
      const releaseOffset=roleText.indexOf('        \n',releaseStart)+'        '.length;
      const releaseLabels=await completionLabels(releaseOffset,'Release role-context completion',['CommonCandidate','ReleaseCandidate']);
      assert(!releaseLabels.includes('DebugCandidate'));
      const outsideOffset=roleText.indexOf('    \n')+'    '.length;
      const outsideLabels=await completionLabels(outsideOffset,'ordinary role-context completion',['CommonCandidate']);
      assert(!outsideLabels.includes('DebugCandidate')&&!outsideLabels.includes('ReleaseCandidate'));
      record('role_context_completions',{outside:['CommonCandidate'],debug:['CommonCandidate','DebugCandidate'],release:['CommonCandidate','ReleaseCandidate']});
    }
    const hover=await vscode.commands.executeCommand('vscode.executeHoverProvider',uri,new vscode.Position(line,column+1));
    assert(hover?.length);record('hover',hover.length);
    const edit = async text => {
      const change=new vscode.WorkspaceEdit();change.replace(uri,new vscode.Range(doc.positionAt(0),doc.positionAt(doc.getText().length)),text);
      assert(await vscode.workspace.applyEdit(change));
      assert(await doc.save());
    };
    if(usesOnd060Fixture(process.env.OND_EXPECTED_LSP_VERSION)) {
      const formatted='var answer: u32 = sumTo(10 as u32)';
      const unformatted='var answer: u32=sumTo(10 as u32)';
      const compact=original.replace(formatted,unformatted);
      const editor=vscode.workspace.getConfiguration('editor',doc);
      assert.notEqual(compact,original);
      await edit(compact);
      assert(fs.readFileSync(uri.fsPath,'utf8').includes(formatted),'Saving an Ond file must format it by default');
      try {
        await editor.update('formatOnSave',false,vscode.ConfigurationTarget.Workspace,true);
        await edit(compact);
        assert(fs.readFileSync(uri.fsPath,'utf8').includes(unformatted), 'Workspace language override must disable format on save');
      } finally {
        await editor.update('formatOnSave',undefined,vscode.ConfigurationTarget.Workspace,true);
      }
    }
    for(const [name,text,message] of [
      ['type_error',original.replace('sumTo(10 as u32)','true'),'boolean literal requires bool type'],
      ['syntax_error',original.replace('sumTo(10 as u32)',')'),'expected expression']
    ]) {
      await edit(text);
      const errors=await until(()=>{const d=vscode.languages.getDiagnostics(uri).filter(d=>d.severity===0);return d.length?d:null;},name);
      const diagnosis=assertExpectedDiagnostic(errors,{source:'ond-lsp',message,line:3});
      record(name,{uri:uri.toString(),...diagnosis});
      await edit(original);
      await until(()=>vscode.languages.getDiagnostics(uri).filter(d=>d.severity===0).length===0,name+' cleared');
      record(name+'_cleared',true);
    }
    results.success=true;
  } catch(error) { results.success=false;results.error=error.stack;throw error; }
  finally {
    fs.writeFileSync(path.join(root,`host-results-${results.run}.json`),JSON.stringify(results,null,2));
    fs.writeFileSync(uri.fsPath,original);
  }
};
