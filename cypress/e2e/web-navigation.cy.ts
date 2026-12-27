describe('Dashboard keyboard ownership', () => {
  it('moves the reference point only, then restores carousel shortcuts after closing settings', () => {
    cy.viewport(1280, 900);
    cy.visit('/dashboard', {
      onBeforeLoad(win) {
        win.localStorage.setItem('ulsa-evo-initial-firmware-onboarding-v1', 'hidden');
      },
    });
    const right = { eventConstructor: 'KeyboardEvent', key: 'ArrowRight', keyCode: 39, which: 39, bubbles: true };
    cy.get('[aria-label="設定メニューを開く"]').click();
    cy.contains('button', '出荷成績書').click();
    cy.get('[aria-label="本体基準の相対風速感度チャート"]').scrollIntoView().focus().trigger('keydown', { key: 'Home' });
    cy.get('.directional-sensitivity-figure output span:first-child').should('have.text', '0°');
    cy.get('.swiper-slide-active').invoke('index').should('eq', 0);
    cy.focused().trigger('keydown', right);
    cy.get('.directional-sensitivity-figure output span:first-child').should('have.text', '1°');
    cy.get('.ble-settings-close').click();
    cy.get('.ble-settings-close').should('not.exist');
    cy.get('.swiper-slide-active').invoke('index').should('eq', 0);
    cy.get('body').trigger('keydown', right);
    cy.get('.swiper-slide-active').invoke('index').should('eq', 1);
  });
});

it('recovers settings after a failed import', () => {
  cy.viewport(390, 844);
  cy.intercept({ url: '**/BLESettingsDrawerBridge.tsx*', times: 1 }, { statusCode: 503, body: 'offline' }).as('failure');
  cy.visit('/dashboard', {
    onBeforeLoad(win) { win.localStorage.setItem('ulsa-evo-initial-firmware-onboarding-v1', 'hidden'); },
  });
  cy.get('[aria-label="設定メニューを開く"]').click();
  cy.wait('@failure');
  cy.contains('再試行').should('be.visible').click();
  cy.get('.ble-settings-close').should('be.visible');
});
