"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const createStatus=require('../lib/status');
const sample={"Leistung.Netto":1400,"Bezug.gesamt":12345.678,"Einspeisung.gesamt":9876.5,"Spannung.L1":230,"Spannung.L2":231,"Spannung.L3":232,"Strom.L1":1.1,"Strom.L2":2.2,"Strom.L3":3.3};
const diag={"Info.MeterFresh":true,"Info.AgePowerS":0.5,"Info.AgeEnergyS":0.5,"Info.TelegramCount":10,"Info.ErrorCount":1};
const off={statusPower:false, statusVoltage:false, statusCurrent:false, statusImport:false, statusExport:false, statusAge:false, statusCounters:false};
test('status defaults also apply to old node configurations',()=>{
    const s=createStatus({},15000,30000);s.capture(sample,1000);
    assert.deepEqual(s.render(1500,diag),{fill:'green',shape:'dot',text:'Bezug 1400 W | ↓ 12345.678 kWh | Alter 0.5/0.5 s'});
});
test('all seven choices, signed power and exact display units',()=>{
    const s=createStatus(Object.fromEntries(Object.keys(off).map(k=>[k,true])),15000,30000);
    s.capture({...sample,'Leistung.Netto':-250},1000);
    assert.equal(s.render(1500,diag).text,'Einspeisung 250 W | U 230.0/231.0/232.0 V | I 1.10/2.20/3.30 A | ↓ 12345.678 kWh | ↑ 9876.500 kWh | Alter 0.5/0.5 s | T 10 / F 1');
    const zero=createStatus({...off,statusPower:true},15000,30000);zero.capture({'Leistung.Netto':0},1000);assert.equal(zero.render(1000,diag).text,'Bezug 0 W');
});
test('all choices off, individual overrides and independent cache',()=>{
    const s=createStatus(off,15000,30000);s.capture(sample,1000);assert.equal(s.render(1500,diag).text,'Empfängt');
    const one=createStatus({...off,statusImport:true},15000,30000);one.capture(sample,1000);assert.equal(one.render(1500,diag).text,'↓ 12345.678 kWh');
    const second=createStatus({...off,statusImport:true},15000,30000);assert.equal(second.render(1500,diag).text,'↓ — kWh');
});
test('partial telegram does not fabricate new groups; individual age limits',()=>{
    const s=createStatus({...off,statusPower:true,statusImport:true,statusVoltage:true},15000,30000);s.capture(sample,1000);
    s.capture({'Leistung.Ein':2000,'Spannung.L1':240,'Bezug.gesamt':12346},16000);
    assert.equal(s.render(16000,diag).fill,'green');
    assert.deepEqual(s.render(16001,diag),{fill:'yellow',shape:'ring',text:'Bezug 1400 W (alt) | U 230.0/231.0/232.0 V (alt) | ↓ 12346.000 kWh'});
    assert.match(s.render(46001,diag).text,/12346\.000 kWh \(alt\)/);
});
test('missing values, reset after disconnect, clock reversal and diagnostic freshness',()=>{
    const s=createStatus({},15000,30000);
    const unknown={...diag,'Info.MeterFresh':false,'Info.AgePowerS':null,'Info.AgeEnergyS':null};
    assert.deepEqual(s.render(1000,unknown),{fill:'yellow',shape:'ring',text:'Leistung — | ↓ — kWh | Alter —/— s'});
    s.capture(sample,1000);assert.equal(s.render(999,diag).fill,'yellow');assert.equal(s.render(1000,unknown).fill,'yellow');
    s.reset();assert.match(s.render(1001,unknown).text,/Leistung —/);
});
test('editor registers every status field with defaults and includes offline help',()=>{
    const html=fs.readFileSync(path.join(__dirname,'../nodes/kaifa-vkw.html'),'utf8');
    let type, registration;
    vm.runInNewContext(html.split('<script type="text/javascript">')[1].split('</script>')[0],{RED:{nodes:{registerType(t,r){type=t;registration=r;}},validators:{number:()=>()=>true}}});
    assert.equal(type,'kaifa-vkw');
    for (const [k,v] of Object.entries({"statusPower":true,"statusVoltage":false,"statusCurrent":false,"statusImport":true,"statusExport":false,"statusAge":true,"statusCounters":false})) {
        assert.equal(registration.defaults[k].value,v);assert.equal(html.split('id="node-input-'+k+'"').length,2);
    }
    assert.equal(registration.inputs,1);assert.equal(registration.outputs,2);assert.equal(registration.credentials.meterKey.type,'password');
    assert.match(html,/<script type="text\/html" data-help-name="kaifa-vkw">/);
    for (const section of ['Inbetriebnahme','Statusanzeige','Ausgänge','globale Variablen','Fehlerbehebung','Technische Grenzen','Update und Referenzen']) assert.ok(html.includes(section));
});
