const INITIAL_FIRMWARE_ONBOARDING_STORAGE_KEY = 'ulsa-evo-initial-firmware-onboarding-v1';

const hideInitialFirmwareOnboarding = (window: Window) => {
  window.localStorage.setItem(INITIAL_FIRMWARE_ONBOARDING_STORAGE_KEY, 'hidden');
};

const expect44px = (selector: string) => {
  cy.get(selector).each(($control) => {
    expect($control[0].getBoundingClientRect().height, selector).to.be.closeTo(44, 0.5);
  });
};

describe('44px control height normalization', () => {
  it('keeps graph tabs, gauge controls, and BLE primary actions at 44px', () => {
    cy.viewport(393, 852);
    const requestPort = cy.stub().rejects(new Error('Unexpected USB request'));
    cy.visit('/dashboard', {
      onBeforeLoad(window) {
        hideInitialFirmwareOnboarding(window);
        Object.defineProperty(window.navigator, 'serial', { configurable: true, value: { requestPort } });
      },
    });

    for (const width of [320, 393]) {
      cy.viewport(width, 852);
      cy.get('.usb-connection-row').should(($row) => {
        expect($row[0].scrollWidth).to.be.at.most($row[0].clientWidth + 1);
        const buttons = $row[0].querySelectorAll('button');
        expect(buttons).to.have.length(2);
        const [ble, usb] = Array.from(buttons, (button) => button.getBoundingClientRect());
        expect(ble.right).to.be.at.most(usb.left);
        expect(usb.right).to.be.at.most(width);
      });
      for (const transport of ['BLE', 'USB']) {
        const selector = '.usb-connection-row button[aria-label="' + transport + 'で本体に接続"]';
        cy.get(selector).should('be.visible').and('be.enabled');
        expect44px(selector);
      }
    }
    cy.get('button[aria-label="BLEで本体に接続"]').click();
    cy.get('ion-modal.ble-modal').should('be.visible');
    expect44px('.ble-modal-footer > ion-button');
    cy.get('.ble-modal-close').click();
    cy.get('.usb-connection-row').should('be.visible');
    cy.wrap(requestPort).should('not.have.been.called');

    cy.get('[aria-label="次のカルーセルを表示"]').click();
    expect44px('.gauge-control-button');

    cy.get('[aria-label="次のカルーセルを表示"]').click();
    expect44px('.chart-segment');
    expect44px('.chart-segment ion-segment-button');
    cy.get('.chart-segment ion-segment-button[value="temperature"] ion-label')
      .should('have.text', '音仮温度')
      .then(($label) => {
        expect($label[0].scrollWidth, '音仮温度 tab overflow')
          .to.be.at.most($label[0].clientWidth + 1);
      });
    cy.get('.line-chart-surface canvas').should('be.visible');
    cy.get('.line-chart-surface').then(($surface) => {
      const surfaceRect = $surface[0].getBoundingClientRect();
      cy.get('.time-scale-buttons').then(($controls) => {
        const controlsRect = $controls[0].getBoundingClientRect();
        expect(surfaceRect.bottom, 'portrait plot ends before controls')
          .to.be.at.most(controlsRect.top + 1);
      });
    });
    cy.viewport(320, 568);
    cy.get('.chart-segment ion-segment-button[value="temperature"] ion-label')
      .should('have.text', '音仮温度')
      .then(($label) => {
        expect($label[0].scrollWidth, '320px 音仮温度 tab overflow')
          .to.be.at.most($label[0].clientWidth + 1);
      });
  });

  it('keeps every graph tab and time label inside the narrow carousel', () => {
    cy.viewport(320, 740);
    cy.visit('/dashboard', { onBeforeLoad: hideInitialFirmwareOnboarding });
    cy.get('[aria-label="次のカルーセルを表示"]').click({ scrollBehavior: 'center' });
    cy.get('[aria-label="次のカルーセルを表示"]').click({ scrollBehavior: 'center' });
    cy.get('.swiper-slide-active .chart-segment').then(($tabs) => {
      $tabs[0].scrollIntoView({ block: 'center' });
    });
    cy.get('.chart-segment').should('be.visible').should(($tabs) => {
      expect($tabs[0].scrollWidth).to.be.at.most($tabs[0].clientWidth + 1);
    });
    cy.contains('.time-scale-btn', '1min').should(($label) => {
      const range = $label[0].ownerDocument.createRange();
      range.selectNodeContents($label[0]);
      expect(range.getClientRects().length).to.equal(1);
    });
    cy.get('.chart-fullscreen-button').should(($button) => {
      const rect = $button[0].getBoundingClientRect();
      const back = $button[0].ownerDocument.querySelector('.carousel-nav.prev')!.getBoundingClientRect();
      expect(rect.bottom <= back.top || rect.left >= back.right).to.equal(true);
    });
  });

  it('keeps the shipping report and card subtitles readable at 320px', () => {
    cy.viewport(320, 568);
    cy.visit('/cypress/drawer-layout-harness.html?mode=ios&scenario=connected');
    cy.get('html[data-drawer-layout-harness="ready"]').should('exist');
    for (const label of ['出荷成績書', 'カード/ログ']) {
      cy.contains('.ble-settings-nav-item', label).find('small').should(($text) => {
        expect($text[0].scrollWidth).to.be.at.most($text[0].clientWidth + 1);
        expect($text[0].scrollHeight).to.be.at.most($text[0].clientHeight + 1);
      });
    }
  });

  it('keeps firmware selection and preparation controls at 44px', () => {
    cy.viewport(393, 852);
    cy.visit('/cypress/drawer-layout-harness.html?mode=ios&scenario=connected');
    cy.get('html[data-drawer-layout-harness="ready"]').should('exist');
    cy.contains('.ble-settings-nav-item > span', 'FW更新').click();

    expect44px('.firmware-release-select');
    expect44px('.firmware-update-entry-primary');
  });
});
