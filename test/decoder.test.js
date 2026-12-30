"use strict";
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {decrypt,decodeValues}=require('../lib/decoder');
const key=Buffer.alloc(16,0x01); // synthetic test key, never a real meter key
function reading(code,n,scale=0){
    const v=Buffer.alloc(4); v.writeUInt32BE(n);
    return Buffer.concat([Buffer.from([2,3,9,6]),Buffer.from(code,'hex'),Buffer.from([6]),v,Buffer.from([2,2,15,scale&255,22,0])]);
}
function plaintext(){return Buffer.concat([Buffer.from([0x0f,0,0,0,0,0,1,3]),reading('0100010700ff',1650),reading('0100020700ff',250),reading('0100010800ff',12345678)]);}
function apdu(plain,security=0x20){
    const title=Buffer.from('SYNTH001'), counter=Buffer.from([0,0,0,42]);
    const iv=Buffer.concat([title,counter,Buffer.from([0,0,0,2])]);
    const cipher=crypto.createCipheriv('aes-128-ctr',key,iv);
    const data=Buffer.concat([cipher.update(plain),cipher.final()]);
    return Buffer.concat([Buffer.from([0xdb,8]),title,Buffer.from([data.length+5,security]),counter,data]);
}
function frame(data,control){const body=Buffer.concat([Buffer.from([0x53,0xff,control,1,0x67]),data]);return Buffer.concat([Buffer.from([0x68,body.length,body.length,0x68]),body,Buffer.from([body.reduce((a,b)=>(a+b)&255,0),0x16])]);}
test('DLMS encryption-only profiles 0x20 and 0x21 and OBIS mapping',()=>{
    for(const security of [0x20,0x21]) assert.deepEqual(decodeValues(decrypt(apdu(plaintext(),security),key)),{'Leistung.Ein':1650,'Leistung.Aus':250,'Bezug.gesamt':12345.678});
});
test('reject unsupported security profile and malformed APDU',()=>{
    assert.throws(()=>decrypt(apdu(plaintext(),0x30),key),/Sicherheitsprofil/);
    assert.throws(()=>decrypt(apdu(plaintext()).subarray(0,-1),key),/länge/);
    assert.throws(()=>decodeValues(Buffer.concat([plaintext(),Buffer.from([0])])),/Zusätzliche/);
});
test('scale and 64-bit decimal energy from typed DLMS',()=>{
    const p=Buffer.concat([Buffer.from([15,0,0,0,0,0,1,1]),reading('0100200700ff',2314,-1)]);
    assert.equal(decodeValues(p)['Spannung.L1'],231.4);
    const b=Buffer.alloc(8);b.writeBigUInt64BE(12345678901n);
    const q=Buffer.concat([Buffer.from([15,0,0,0,0,0,1,1,2,2,9,6]),Buffer.from('0100010800ff','hex'),Buffer.from([21]),b]);
    assert.equal(decodeValues(q)['Bezug.gesamt'],12345678.901);
});
test('Node integration: fragmented telegram, split output, globals, bad checksum, stop and close', async(t)=>{
    t.mock.method(require('../lib/usb-devices'),'listDevices',()=>[{device:'/dev/ttyUSB7',serial:'SYNTH'}]);
    const cp=require('node:child_process'); const {EventEmitter}=require('node:events'); const {PassThrough,Writable}=require('node:stream');
    const old=cp.spawn; let child, ctor, credentialDef;
    cp.spawn=()=>{const c=new EventEmitter();c.stdout=new PassThrough();c.stderr=new PassThrough();c.stdin=new Writable({write(_c,_e,cb){cb();}});c.stdin.on('finish',()=>setImmediate(()=>c.emit('close',0,null)));c.kill=()=>setImmediate(()=>c.emit('close',0,null));child=c;return c;};
    const globalValues={},sent=[],statuses=[];
    const RED={httpAdmin:{get(){}},auth:{needsPermission(){return()=>{};}},nodes:{createNode(n){const ee=new EventEmitter();n.on=ee.on.bind(ee);n.emit=ee.emit.bind(ee);n.context=()=>({global:{set(keys,vals){keys.forEach((k,i)=>globalValues[k]=vals[i]);}}});n.status=s=>statuses.push(s);n.error=e=>{throw Error(e);};n.send=m=>sent.push(m);n.credentials={meterKey:key.toString('hex')};},registerType(_t,c,opts){ctor=c;credentialDef=opts;}}};
    let n;
    try {
        require('../nodes/kaifa-vkw')(RED);assert.equal(credentialDef.credentials.meterKey.type,'password');
        n=new ctor({device:'/dev/ttyUSB0',serial:'SYNTH',autostart:false});assert.equal(Object.keys(globalValues).length,0);
        n.emit('input',{payload:'start'},null,()=>{});
        const bad=frame(Buffer.from([1,2]),0x10);bad[bad.length-2]^=1;child.stdout.write(bad);
        const a=apdu(plaintext());const f1=frame(a.subarray(0,20),0);const f2=frame(a.subarray(20),0x11);
        child.stdout.write(f1.subarray(0,5));child.stdout.write(Buffer.concat([f1.subarray(5),f2]));
        const m=sent.find(x=>x[0])[0];assert.equal(m.topic,'KAIFA-HAUS/werte');assert.equal(m.payload['Leistung.Netto'],1400);assert.equal(m.payload['Info.ErrorCount'],1);assert.equal(globalValues['KAIFA-HAUS.Leistung.Ein'],1650);assert.equal(globalValues['KAIFA-HAUS.Leistung.Netto'],1400);assert.ok(!Object.hasOwn(globalValues,'KAIFA-HAUS.Leistung'));assert.equal(globalValues['KAIFA-HAUS.Info.MeterFresh'],true);
        assert.equal(statuses.at(-1).fill,'green');
        assert.match(statuses.at(-1).text,/Bezug 1400 W \| ↓ 12345\.678 kWh \| Alter 0\.0\/0\.0 s/);
        const before=sent.length;
        const oldStatus=statuses.at(-1).text;
        await new Promise(resolve=>setTimeout(resolve,1100));
        assert.notEqual(statuses.at(-1).text,oldStatus);assert.equal(sent.length,before);
        // A valid frame containing an unsupported DLMS profile must stay red until recovery.
        child.stdout.write(frame(apdu(plaintext(),0x30),0x10));
        assert.equal(statuses.at(-1).fill,'red');
        await new Promise(resolve=>setTimeout(resolve,1100));
        assert.equal(statuses.at(-1).fill,'red');
        child.stdout.write(frame(apdu(plaintext()),0x10));
        assert.equal(statuses.at(-1).fill,'green');
        n.emit('input',{payload:'stop'},null,()=>{});assert.equal(globalValues['KAIFA-HAUS.Info.MeterFresh'],false);
        assert.equal(statuses.at(-1).fill,'grey');
        await new Promise(resolve=>n.emit('close',false,resolve));n=null;
        const valueOptions = {
            "Leistung.Ein": {output:false, alias:"Netz.Bezug"},
            "Leistung.Aus": {global:false},
            "Leistung.Netto": {alias:"Bilanz"},
            "Info.MeterFresh": {alias:"Aktuell"},
            "Info.Connected": {global:false}
        };
        n = new ctor({serial:"SYNTH",prefix:"Test",valueOptions});
        n.emit("input",{payload:"start"});
        child.stdout.write(frame(apdu(plaintext()),0x10));
        const payload = sent.at(-1)[0].payload;
        assert.equal(payload.Bilanz,1400);
        assert.equal(payload["Leistung.Aus"],250);
        assert.equal(payload.Aktuell,true);
        assert.ok(!("Netz.Bezug" in payload) && !("Leistung.Ein" in payload));
        assert.equal(globalValues["Test.Netz.Bezug"],1650);
        assert.equal(globalValues["Test.Bilanz"],1400);
        assert.ok(!("Test.Leistung.Aus" in globalValues));
        await new Promise(resolve=>setTimeout(resolve,1100));
        n.emit("input",{payload:"stop"});
        assert.equal(globalValues["Test.Aktuell"],false);
        assert.ok(!("Test.Info.Connected" in globalValues));
        assert.ok(!("Test.Info.MeterFresh" in globalValues));
    } finally {if(n) await new Promise(resolve=>n.emit('close',false,resolve));cp.spawn=old;}
});
test('optional raw OBIS includes unknown registers with scale and unit',()=>{
    const raw={}; const p=Buffer.concat([Buffer.from([15,0,0,0,0,0,1,2]),reading('0100200700ff',2314,-1),reading('01000e0700ff',500,-1)]);
    assert.equal(decodeValues(p,raw)['Spannung.L1'],231.4);
    assert.deepEqual(raw['1-0:14.7.0*255'],{type:'double-long-unsigned',value:500,scaler:-1,unit:0});
});
test('compact array with typed structure and values',()=>{
    const v=Buffer.alloc(4);v.writeUInt32BE(1000);
    const row=Buffer.concat([Buffer.from([6]),Buffer.from('0100010700ff','hex'),v]);
    const p=Buffer.concat([Buffer.from([15,0,0,0,0,0,19,2,2,9,6,row.length]),row]);
    // Compact arrays are read as rows and passed through the same label/value collector.
    // Also support compact arrays nested inside a regular array.
    const nested=Buffer.concat([p.subarray(0,6),Buffer.from([1,1]),p.subarray(6)]);
    assert.equal(decodeValues(p)["Leistung.Ein"],1000);
    assert.equal(decodeValues(nested)["Leistung.Ein"],1000);
});
