"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const {fields, select, selectionError} = require("../lib/selection");

test("editor and runtime agree on all names and validation", () => {
    const html = fs.readFileSync(require.resolve("../nodes/kaifa-vkw.html"), "utf8");
    const script = html.split('<script type="text/javascript">')[1].split('</script>')[0];
    const lib = fs.readFileSync(require.resolve("../lib/selection"), "utf8");
    assert.ok(script.includes(lib.slice(lib.indexOf("const fields"),lib.indexOf("function select("))));
    assert.equal(new Set(fields).size,26);
    let definition;
    vm.runInNewContext(script,{RED:{nodes:{registerType(_,d){definition=d;}},validators:{number:()=>()=>true}}});
    const validate = definition.defaults.valueOptions.validate;
    assert.ok(validate(undefined));
    for (const alias of ["Leistung.Aus","Leistung","A..B","__proto__.X","A.constructor"]) {
        assert.equal(validate({"Leistung.Ein":{alias}}),false);
    }
    assert.ok(validate({"Leistung.Ein":{alias:"Leistung.Aus",global:false},"Leistung.Aus":{output:false}}));
});

test("independent targets preserve values, defaults and incoming keys", () => {
    const values = Object.fromEntries(fields.map((key,i)=>[key,i]));
    for (const target of ["output","global"]) assert.deepEqual(select(values,undefined,target),values);
    const rules = Object.fromEntries(fields.map(key=>[key,{global:false,output:false}]));
    assert.equal(selectionError(rules,fields),"");
    assert.deepEqual(select(values,rules,"output"),{});
    assert.deepEqual(select(values,rules,"global"),{});
    const input = {"Info.Connected":false,"Info.AgeEnergyS":null,"Leistung.Ein":0};
    const options = {"Info.Connected":{output:false},"Info.AgeEnergyS":{global:false},"Leistung.Ein":{alias:" Netz.W "}};
    assert.deepEqual(select(input,options,"global"),{"Info.Connected":false,"Netz.W":0});
    assert.deepEqual(select(input,options,"output"),{"Info.AgeEnergyS":null,"Netz.W":0});
    assert.equal(input["Leistung.Ein"],0);
});
