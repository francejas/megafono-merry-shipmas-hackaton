import { describe, expect, it } from 'vitest';
import { stripName } from '@/src/reports/repo';

describe('stripName', () => {
  it('no toca palabras que contienen el nombre', () => {
    expect(stripName('esta mañana hay un pozo, Ana', 'Ana')).toBe('esta mañana hay un pozo');
    expect(stripName('La semana pasada, ventana rota. Ana', 'Ana')).toBe('La semana pasada, ventana rota.');
  });

  it('respeta los prefijos y sufijos: Analía con Ana, Luzuriaga con Luz', () => {
    expect(stripName('Habla Analía, firma Ana', 'Ana')).toBe('Habla Analía, firma');
    expect(stripName('Me robaron en Luzuriaga. Luz', 'Luz')).toBe('Me robaron en Luzuriaga.');
  });

  it('un nombre que también es palabra: saca el nombre y conserva la palabra', () => {
    expect(stripName('Poste sin luz, avisa Luz', 'Luz')).toBe('Poste sin luz, avisa');
  });

  it('nombres con la letra s: se sacan sin comerse letras del resto', () => {
    expect(stripName('Soy Rosa, me robaron. Rosa', 'Rosa')).toBe('Soy, me robaron.');
    expect(stripName('Soy Luis, me robaron la bici', 'Luis')).toBe('Soy, me robaron la bici');
    expect(stripName('Soy Marcos Sosa, me robaron la moto', 'Marcos Sosa')).toBe('Soy, me robaron la moto');
    expect(stripName('Marcos Sosa vive en las Rosas', 'Marcos Sosa')).toBe('vive en las Rosas');
  });

  it('con nombre y apellido saca el nombre completo y cada parte suelta', () => {
    expect(stripName('Habla Juana Pérez: robo', 'Juana Pérez')).toBe('Habla: robo');
    expect(stripName('Soy Juana, me robaron. Pérez', 'Juana Pérez')).toBe('Soy, me robaron.');
    expect(stripName('SOY JUANA PÉREZ', 'juana pérez')).toBe('SOY');
  });

  it('limpia espacios y comas sueltas', () => {
    expect(stripName('Hola, Rosa, vi una moto,  Rosa, en Güemes', 'Rosa')).toBe('Hola, vi una moto, en Güemes');
    expect(stripName('Rosa, Rosa: hola', 'Rosa')).toBe('hola');
  });

  it('sin nombre devuelve el texto igual', () => {
    expect(stripName('hola  mundo', undefined)).toBe('hola  mundo');
  });
});
