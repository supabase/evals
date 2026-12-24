import { describe, expect, it } from 'vitest';
import {
  positiveInteger,
  readExperimentFilters,
  readFlag,
  readRepeatedFlag,
  readSuiteFilters,
} from './cli-args.js';

describe('readFlag', () => {
  it('reads flags in both --name value and --name=value form', () => {
    expect(readFlag(['--runs', '3'], 'runs')).toBe('3');
    expect(readFlag(['--runs=3'], 'runs')).toBe('3');
    expect(readFlag(['--other', 'x'], 'runs')).toBeUndefined();
    expect(() => readFlag(['--runs'], 'runs')).toThrow(
      '--runs requires a value'
    );
    expect(() => readFlag(['--runs', '--other'], 'runs')).toThrow(
      '--runs requires a value'
    );
    expect(() => readFlag(['--runs='], 'runs')).toThrow(
      '--runs requires a value'
    );
  });
});

describe('positiveInteger', () => {
  it('rejects non-positive-integer CLI options', () => {
    expect(positiveInteger('3', 'runs')).toBe(3);
    expect(() => positiveInteger('0', 'runs')).toThrow(
      '--runs must be a positive integer'
    );
    expect(() => positiveInteger('-1', 'runs')).toThrow(
      '--runs must be a positive integer'
    );
    expect(() => positiveInteger('1.5', 'runs')).toThrow(
      '--runs must be a positive integer'
    );
    expect(() => positiveInteger('abc', 'runs')).toThrow(
      '--runs must be a positive integer'
    );
  });
});

describe('readExperimentFilters', () => {
  it('reads repeated and comma-separated experiment names', () => {
    expect(
      readExperimentFilters(['--experiment', 'grok-4.7,codex-gpt-6-luna'])
    ).toEqual(['grok-4.7', 'codex-gpt-6-luna']);
    expect(() =>
      readExperimentFilters(['--experiment', 'benchmark/grok-4.7'])
    ).toThrow('Expected an experiment name');
  });
});

describe('readRepeatedFlag', () => {
  it('preserves omitted filters and valid repeated lists', () => {
    expect(readRepeatedFlag([], 'eval')).toEqual([]);
    expect(
      readRepeatedFlag(['--eval=one, two', '--eval', 'three'], 'eval')
    ).toEqual(['one', 'two', 'three']);
    expect(readRepeatedFlag(['--eval=,one,,two,'], 'eval')).toEqual([
      'one',
      'two',
    ]);
  });

  it.each(['', ' ', ',,', ' , , '])(
    'rejects an explicitly empty filter %j in both argument forms',
    (value) => {
      for (const name of ['eval', 'suite', 'experiment']) {
        expect(() => readRepeatedFlag([`--${name}=${value}`], name)).toThrow(
          `--${name} requires a value`
        );
        expect(() => readRepeatedFlag([`--${name}`, value], name)).toThrow(
          `--${name} requires a value`
        );
      }
    }
  );

  it('rejects an empty occurrence even alongside valid values', () => {
    expect(() => readRepeatedFlag(['--eval=one', '--eval='], 'eval')).toThrow(
      '--eval requires a value'
    );
    expect(() =>
      readRepeatedFlag(['--eval', ',,', '--eval=one'], 'eval')
    ).toThrow('--eval requires a value');
  });

  it('keeps absent filters distinct from empty public filter options', () => {
    expect(readSuiteFilters([])).toEqual([]);
    expect(readExperimentFilters([])).toEqual([]);
    expect(() => readSuiteFilters(['--suite=,,'])).toThrow(
      '--suite requires a value'
    );
    expect(() => readExperimentFilters(['--experiment', ' , '])).toThrow(
      '--experiment requires a value'
    );
  });
});
