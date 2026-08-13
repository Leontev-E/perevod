'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  looksTransliterated,
  sameIdentity,
  assignPersonTargets,
  reconcileAuditReplacements,
} = require('../src/personNames');

const UZ_RULES = {
  nameExamples: ['Азиз', 'Шахноза', 'Дилшод', 'Мадина', 'Жасур', 'Саида', 'Отабек', 'Нилуфар'],
  surnameExamples: ['Каримов', 'Раҳмонова', 'Турсунов', 'Юлдашева'],
};

test('a name merely rewritten in another script is not a localized name', () => {
  assert.equal(looksTransliterated('Zygmunt Majewski', 'Зигмунт Майевский'), true);
  assert.equal(looksTransliterated('Agata Borowska', 'Агата Боровска'), true);
  assert.equal(looksTransliterated('Zygmunt Majewski', 'Азиз Каримов'), false);
});

test('inflections of one name are the same identity, two people are not', () => {
  assert.equal(sameIdentity('Беата', 'Беатадан'), true);
  assert.equal(sameIdentity('Beata', 'Beaty'), true);
  assert.equal(sameIdentity('Милена', 'Беата'), false);
});

test('transliterated targets are replaced with real local names', () => {
  const plan = assignPersonTargets([
    { mentions: ['Zygmunt Majewski', 'Zygmunta Majewskiego'], target: 'Зигмунт Майевский' },
  ], UZ_RULES);
  assert.equal(plan.persons.length, 1);
  assert.notEqual(plan.persons[0].target, 'Зигмунт Майевский');
  assert.equal(plan.changes[0].reason, 'transliterated');
});

test('two different people never share one name', () => {
  const plan = assignPersonTargets([
    { mentions: ['Milena'], target: 'Нилуфар' },
    { mentions: ['Beata'], target: 'Нилуфар' },
    { mentions: ['Edyta'], target: 'Саида' },
  ], UZ_RULES);
  const targets = plan.persons.map(p => p.target);
  assert.equal(new Set(targets).size, targets.length);
  assert.ok(plan.changes.some(c => c.reason === 'collision'));
});

test('a person keeps the shape of the name the page uses', () => {
  const plan = assignPersonTargets([
    { mentions: ['Zygmunt Majewski'], target: 'Зигмунт Майевский' },
  ], UZ_RULES);
  assert.equal(plan.persons[0].target.split(/\s+/).length, 2);
});

test('the finished-copy audit cannot merge two people into one name', () => {
  const { replacements, merges } = reconcileAuditReplacements([
    { from: 'Милена', to: 'Нилуфар', kind: 'person' },
    { from: 'Беата', to: 'Нилуфар', kind: 'person' },
    { from: 'Варшава', to: 'Тошкент', kind: 'geo' },
  ], [], UZ_RULES);
  assert.equal(merges, 1);
  const persons = replacements.filter(r => r.kind === 'person');
  assert.equal(new Set(persons.map(r => r.to)).size, 2);
  assert.equal(replacements.filter(r => r.kind === 'geo').length, 1);
});

test('the audit may still normalize inflections of the same person', () => {
  const { replacements, merges } = reconcileAuditReplacements([
    { from: 'Беата', to: 'Мадина', kind: 'person' },
    { from: 'Беатадан', to: 'Мадина', kind: 'person' },
  ], [], UZ_RULES);
  assert.equal(merges, 0);
  assert.equal(replacements.length, 2);
  assert.ok(replacements.every(r => r.to === 'Мадина'));
});

test('an identity the plan already assigned is not renamed again', () => {
  const { replacements } = reconcileAuditReplacements(
    [{ from: 'Мадина', to: 'Гулнора', kind: 'person' }],
    ['Мадина'],
    UZ_RULES,
  );
  assert.equal(replacements.length, 0);
});
