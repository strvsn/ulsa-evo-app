const visitHarness = (scenario: 'connected' | 'disconnected' = 'disconnected') => {
  cy.viewport(393, 852);
  cy.visit(`/cypress/drawer-layout-harness.html?mode=ios&scenario=${scenario}`);
  cy.get('html[data-drawer-layout-harness="ready"][data-ionic-mode="ios"]')
    .should('exist');
};

describe('settings drawer compact actions', () => {
  it('draws one rounded surface for measurement and time save buttons in the light theme', () => {
    cy.viewport(393, 852);
    cy.visit('/cypress/drawer-layout-harness.html?mode=ios&scenario=connected&theme=light');
    cy.get('.ble-settings-drawer-light').should('exist');

    const expectSingleRoundedSurface = (selector: string) => {
      cy.get(selector).each(($button) => {
        const host = $button[0];
        const nativeButton = host.shadowRoot?.querySelector('button');
        expect(nativeButton, 'Ionic button surface').not.to.equal(null);
        expect(getComputedStyle(host).borderTopWidth, 'outer border').to.equal('0px');
        expect(getComputedStyle(host).backgroundColor, 'outer background').to.equal('rgba(0, 0, 0, 0)');
        expect(getComputedStyle(host).boxShadow, 'outer shadow').to.equal('none');
        expect(Number.parseFloat(getComputedStyle(nativeButton!).borderTopLeftRadius), 'button corner radius')
          .to.be.greaterThan(0);
      });
    };

    cy.contains('.ble-settings-nav-item > span', '計測設定').click();
    expectSingleRoundedSurface('.i2c-config-row ion-button.device-setting-save');

    cy.contains('.ble-settings-nav-item > span', '時刻').click();
    expectSingleRoundedSurface('ion-button[data-testid="rtc-time-sync"]');
  });

  it('keeps inline controls compact without shrinking the 44px touch target', () => {
    visitHarness();

    cy.contains('.ble-settings-nav-item > span', '計測設定').click();
    cy.get('.i2c-config-actions > ion-button.control-button')
      .should('have.length', 2)
      .each(($button) => {
        const button = $button[0];
        const rect = button.getBoundingClientRect();
        const style = getComputedStyle(button);

        expect(rect.height, button.textContent?.trim()).to.be.at.least(44);
        expect(rect.height, button.textContent?.trim()).to.be.at.most(45);
        expect(rect.width, button.textContent?.trim()).to.be.at.least(44);
        expect(style.marginTop).to.equal('0px');
        expect(style.marginBottom).to.equal('0px');
        expect(Number.parseFloat(style.fontSize)).to.be.within(12, 16);
        expect(rect.width, 'inline action is not a full-width primary action')
          .to.be.lessThan(button.parentElement!.getBoundingClientRect().width);
      });
  });

  it('does not compact full-width primary actions', () => {
    visitHarness();

    cy.contains('.ble-settings-nav-item > span', '情報').click();
    cy.contains('.app-information-actions ion-button', '初回セットアップガイド')
      .should('have.css', 'width')
      .then(() => {
        cy.get('.app-information-actions ion-button').first().then(($button) => {
          const button = $button[0];
          const parent = button.parentElement;
          const style = getComputedStyle(button);

          expect(parent).not.to.equal(null);
          expect(button.getBoundingClientRect().width)
            .to.be.closeTo(parent!.getBoundingClientRect().width, 0.5);
          expect(Number.parseFloat(style.fontSize)).to.be.greaterThan(12);
        });
      });
  });

  it('aligns measurement fields with their apply buttons and hides the unsafe I2C address editor', () => {
    visitHarness('connected');

    cy.contains('.ble-settings-nav-item > span', '計測設定').click();
    cy.contains('0〜255の番号で本体を区別します。保存するとすぐ反映されます。')
      .should('be.visible');
    cy.get('[data-testid="i2c-address-input"]').should('not.exist');
    cy.contains('I2C Address').should('not.exist');

    cy.get('.i2c-config-row').should('have.length', 3).each(($row) => {
      const field = $row[0].querySelector<HTMLElement>('ion-input, ion-select');
      const button = $row[0].querySelector<HTMLElement>('.i2c-config-apply');
      expect(field, 'measurement field').not.to.equal(null);
      expect(button, 'apply button').not.to.equal(null);
      expect(field!.getBoundingClientRect().height).to.be.closeTo(44, 0.5);
      expect(button!.getBoundingClientRect().height).to.be.closeTo(44, 0.5);
      expect(button!.getBoundingClientRect().width).to.be.greaterThan(44);
    });
  });
});

describe('Material log interval selection', () => {
  for (const theme of ['light', 'dark']) {
    it(`keeps selected text on a contrasting surface in ${theme} mode`, () => {
      cy.viewport(393, 852);
      cy.visit(`/cypress/drawer-layout-harness.html?mode=md&scenario=connected&theme=${theme}`);
      cy.contains('.ble-settings-nav-item > span', 'カード/ログ').click();
      const selected = '.log-interval-target-segment ion-segment-button.md.segment-button-checked';
      const background = theme === 'light' ? 'rgb(0, 109, 105)' : 'rgb(94, 234, 212)';
      const foreground = theme === 'light' ? 'rgb(255, 255, 255)' : 'rgb(9, 39, 44)';
      cy.get(selected).should('contain', 'カード').and('have.css', 'background-color', background);
      cy.get(selected).should('have.css', 'color', foreground);
      cy.contains('.log-interval-target-segment ion-segment-button', 'アプリ').click();
      cy.get(selected).should('contain', 'アプリ').and('have.css', 'background-color', background);
      cy.get(selected).should('have.css', 'color', foreground);
    });
  }
});

it('keeps warnings visible with technical details closed and reveals them on demand', () => {
  visitHarness('connected');
  cy.contains('.ble-settings-nav-item', 'カード/ログ').click();
  cy.contains('button', '記録間隔へ').should('not.exist');
  cy.contains('button', 'アプリ内ログへ').should('not.exist');
  cy.contains('エラーで停止').should('be.visible');
  cy.contains('カード形式').should('not.be.visible');
  cy.contains('summary', 'カードの詳細').click();
  cy.contains('カード形式').should('be.visible');
  cy.contains('summary', 'カードの詳細').click();
  cy.contains('長時間の記録にはカード内保存').should('have.class', 'warning')
    .and('have.css', 'border-inline-start-width', '3px');
  cy.contains('保存可能量が不足').should('have.class', 'danger')
    .and('have.css', 'border-inline-start-width', '3px');
  cy.contains('summary', '保存の詳細（最長').click();
  cy.contains('実効書込み可能量').scrollIntoView().should('be.visible');
  cy.contains('summary', '保存済みログの書き出し').click();
  cy.contains('ログはアプリ内に保存されます').should('not.have.class', 'ble-settings-message');
  cy.get('.browser-log-session-table').should('exist');
});

describe('shared card and dialog shadows', () => {
  for (const theme of ['light', 'dark']) {
    it(`matches dashboard, settings and BLE card shadows in ${theme} mode`, () => {
      const mode = theme === 'light' ? 'md' : 'ios';
      const expected = theme === 'light' ? 'rgba(35, 58, 70, 0.12)' : 'rgba(0, 0, 0, 0.16)';
      const card = `${expected} 0px 12px 32px 0px`;
      const dialog = 'rgba(3, 19, 28, 0.42) 0px 24px 72px 0px';
      cy.viewport(834, 1194);
      cy.visit('/cypress/log-recording-harness.html?theme=' + theme);
      cy.get('.log-recording-card').should('have.css', 'box-shadow', card);
      cy.visit('/cypress/drawer-layout-harness.html?scenario=connected&mode=' + mode + '&theme=' + theme);
      cy.get('.ble-settings-card').first().should(($el) => {
        const slate = $el.closest('.ble-settings-drawer-slate').length && theme === 'dark';
        expect($el.css('box-shadow')).to.equal(slate ? 'rgba(5, 18, 26, 0.16) 0px 12px 32px 0px' : card);
      });
      cy.get('.ble-settings-drawer-panel').should('have.css', 'box-shadow').and('contain', '24px 0px 72px');
      cy.visit('/cypress/ble-device-list-harness.html?mode=' + mode + '&theme=' + theme);
      cy.get('html[data-ble-presented=true]').should('exist');
      cy.get('.ble-device-card').first().should('have.css', 'box-shadow', card);
      cy.get('.ble-modal').shadow().find('[part="content"]').should('have.css', 'box-shadow', dialog);
      cy.get('.ble-modal-footer ion-button').shadow().find('button').should('have.css', 'box-shadow', 'none');
      cy.visit('/cypress/firmware-update-harness.html?stage=ready');
      cy.get('html[data-ota-presented=true]').should('exist');
      cy.get('.firmware-update-modal').shadow().find('[part="content"]').should('have.css', 'box-shadow', dialog);
    });
  }
});
