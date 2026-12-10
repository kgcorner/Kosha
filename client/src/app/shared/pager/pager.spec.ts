import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { Pager, firstItemNumber, pageSlice } from './pager';

@Component({
  imports: [Pager],
  template: `<app-pager [total]="total()" noun="funds" [(page)]="page" [(pageSize)]="size" />`,
})
class Host {
  readonly total = signal(53);
  readonly page = signal(1);
  readonly size = signal(25);
}

describe('Pager', () => {
  function create() {
    const fixture = TestBed.createComponent(Host);
    fixture.detectChanges();
    return { fixture, host: fixture.nativeElement as HTMLElement };
  }

  const button = (host: HTMLElement, label: string) =>
    host.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;

  it('slices pages and numbers items', () => {
    expect(pageSlice([1, 2, 3, 4, 5], 2, 2)).toEqual([3, 4]);
    expect(firstItemNumber(3, 25)).toBe(51);
  });

  it('shows the range and total, and moves between pages', () => {
    const { fixture, host } = create();
    expect(host.textContent).toContain('Showing 1–25 of 53 funds');
    expect(host.textContent).toContain('Page 1 of 3');
    expect(button(host, 'Previous page').disabled).toBe(true);

    button(host, 'Next page').click();
    fixture.detectChanges();
    expect(fixture.componentInstance.page()).toBe(2);
    expect(host.textContent).toContain('Showing 26–50 of 53 funds');

    button(host, 'Next page').click();
    fixture.detectChanges();
    expect(host.textContent).toContain('Showing 51–53 of 53 funds');
    expect(button(host, 'Next page').disabled).toBe(true);
  });

  it('returns to page 1 when the page size changes', () => {
    const { fixture, host } = create();
    fixture.componentInstance.page.set(3);
    fixture.detectChanges();

    const select = host.querySelector('select') as HTMLSelectElement;
    select.value = '50';
    select.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    expect(fixture.componentInstance.size()).toBe(50);
    expect(fixture.componentInstance.page()).toBe(1);
    expect(host.textContent).toContain('Page 1 of 2');
  });

  it('keeps the page in range when the list shrinks, and hides controls when not needed', () => {
    const { fixture, host } = create();
    fixture.componentInstance.page.set(3);
    fixture.componentInstance.total.set(8);
    fixture.detectChanges();
    expect(host.textContent).toContain('Showing 1–8 of 8 funds');
    expect(host.querySelector('select')).toBeNull();
    expect(host.querySelector('.pager__nav')).toBeNull();

    fixture.componentInstance.total.set(0);
    fixture.detectChanges();
    expect(host.textContent).toContain('No funds');
  });
});
