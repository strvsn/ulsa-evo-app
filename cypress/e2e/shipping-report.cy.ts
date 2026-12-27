describe('Shipping report saved inspection UI', () => {
  for (const theme of ['light', 'dark']) {
    it(`marks failed wind speed and initial inspections in red in ${theme} mode`, () => {
      cy.viewport(390, 844);
      cy.visit('/cypress/shipping-report-harness.html?scenario=factory-failures&theme=' + theme);
      cy.contains('button', '出荷成績書').click();
      cy.get('td[data-factory-result="2"]').should('have.text', '不合格').invoke('css', 'color').then((red) => {
        const [r, g, b] = red.match(/\d+/g)!.map(Number);
        expect(r).to.be.greaterThan(Math.max(g, b));
        cy.contains('.ble-settings-message.danger', '第1測定風速 / 0°：工場判定 不合格')
          .scrollIntoView().should('be.visible').and('have.css', 'color', red);
      });
    });
    it(`matches the NFC primary action when reading or retrying in ${theme} mode`, () => {
      cy.viewport(320, 568);
      const style = (el: HTMLElement) => {
        const css = el.ownerDocument.defaultView!.getComputedStyle(el);
        return [css.backgroundColor, css.color, css.borderRadius, css.fontSize, css.fontWeight, css.paddingInline];
      };
      cy.visit('/cypress/drawer-layout-harness.html?mode=ios&theme=' + theme);
      cy.contains('.ble-settings-nav-item', 'NFC').click();
      cy.contains('summary', '登録済みのNFCタグを読み取る').click();
      cy.contains('button', 'NFCタグで接続').scrollIntoView().should('be.visible').then(($reference) => {
        const expected = style($reference[0]);
        for (const [scenario, label] of [['manual', '本体から読み取る'], ['communication', '再試行']]) {
          cy.visit('/cypress/shipping-report-harness.html?scenario=' + scenario + '&theme=' + theme);
          cy.contains('button', '出荷成績書').click();
          cy.contains('button', label).scrollIntoView().should('be.visible').should(($button) => {
            const button = $button[0];
            expect(style(button)).to.deep.equal(expected);
            expect(button.dataset.controlVariant).to.equal('primary');
            expect(button.clientHeight).to.be.at.least(44);
            expect(button.scrollWidth).to.be.at.most(button.clientWidth + 1);
          });
        }
      });
    });
  }
  for (const scenario of ['manual', 'disconnected']) {
    it(`shows a separately labelled static reference in ${scenario} without reading the device`, () => {
      cy.viewport(390, 844);
      cy.visit(`/cypress/shipping-report-harness.html?scenario=${scenario}`);
      cy.contains('button', '出荷成績書').click();
      cy.get('[data-testid="directional-sensitivity-reference"]').scrollIntoView().within(() => {
        cy.contains('風速感度チャート').should('be.visible');
        cy.get('[data-testid="directional-sensitivity-scale"]').should('contain', '拡大表示：径方向70〜105%（5%刻み）')
          .and('contain', '中心は70%です（0%原点ではありません）');
        cy.contains('接続中の本体の検査結果や補正後の実測値ではありません').should('be.visible');
        cy.root().should('not.contain.text', '9台').and('not.contain.text', '台数').and('not.contain.text', 'n =').and('not.contain.text', '元資料の期間');
        cy.get('.directional-sensitivity-legend').should('have.text', '━ 参考モデルの風速感度');
        cy.root().should('not.contain.text', '平滑化').and('not.contain.text', '参考範囲（最小〜最大）').and('not.contain.text', '┄ 全周平均100%');
        cy.get('details').should('not.exist');
        cy.get('[data-testid="directional-sensitivity-values"], output').should('not.exist');
        cy.get('[role="group"]').scrollIntoView().focus().trigger('keydown', { key: 'Home' });
        // This overlay intentionally passes pointer events through to the canvas.
        cy.get('figure output').should('have.text', '0° · 100.01%').and(($output) => {
          const label = $output[0];
          expect(label.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })).to.equal(true);
          expect($output.css('pointer-events')).to.equal('none');
          const box = label.getBoundingClientRect();
          const chart = label.closest('[role="group"]')!.getBoundingClientRect();
          expect(box.width).to.be.greaterThan(0);
          expect(box.height).to.be.greaterThan(0);
          expect(box.left).to.be.at.least(chart.left);
          expect(box.top).to.be.at.least(chart.top);
          expect(box.right).to.be.at.most(chart.right);
          expect(box.bottom).to.be.at.most(chart.bottom);
        });
        cy.focused().trigger('keydown', { key: 'ArrowRight' });
        cy.get('figure output').should('have.text', '1° · 100.29%');
        cy.focused().trigger('keydown', { key: 'Home' });
        cy.get('figure output').should('have.text', '0° · 100.01%');
        cy.focused().blur();
        cy.get('output').should('not.exist');
      });
      cy.get('html').should('have.attr', 'data-report-requests', '0');
    });
  }
  it('renders the single smoothed mean and pointer values at small, phone, tablet and desktop widths', () => {
    for (const [width, height, theme] of [[320, 844, 'dark'], [390, 844, 'light'], [820, 1180, 'dark'], [1280, 900, 'light']] as const) {
      cy.viewport(width, height);
      cy.visit(`/cypress/shipping-report-harness.html?scenario=manual&theme=${theme}`);
      cy.contains('button', '出荷成績書').click();
      cy.get('[data-testid="directional-sensitivity-reference"] [role="group"]').scrollIntoView();
      cy.get<HTMLCanvasElement>('[data-testid="directional-sensitivity-reference"] canvas').then(($canvas) => {
        // The tooltip is drawn on the chart, so verify the text painted after each interaction.
        const paint = cy.spy($canvas[0].getContext('2d')!, 'fillText').log(false);
        const checkTooltip = (direction: number) => cy.wrap(null, { log: false }).should(() => {
          const labels = paint.getCalls().map(call => call.args[0]);
          const mean = labels.findLastIndex(text => /^平均 \d+\.\d{2}%$/.test(text));
          expect(mean, 'tooltip with mean sensitivity').to.be.greaterThan(0);
          expect(labels[mean - 1]).to.match(/^\d+°$/);
          expect(Math.abs(Number.parseInt(labels[mean - 1]) - direction)).to.be.at.most(3);
        });
        const box = $canvas[0].getBoundingClientRect();
        const offset = Math.min(box.width, box.height) * .20;
        cy.wrap($canvas).trigger('mousemove', { clientX: box.left + box.width * .50 + offset, clientY: box.top + box.height * .51, force: true });
        checkTooltip(90).then(() => paint.resetHistory());
        cy.wrap($canvas).click(box.width * .50 - offset, box.height * .51);
        checkTooltip(270);
      });
      cy.get('[data-testid="directional-sensitivity-reference"] canvas').trigger('mouseout', { force: true });
      cy.get('[data-testid="directional-sensitivity-reference"] [role="group"]').then(($group) => $group[0].blur());
      cy.wait(150); // Let the existing ECharts tooltip hide before recording its underlying curves.
      cy.get('[data-testid="directional-sensitivity-reference"] figure').scrollIntoView().screenshot(`directional-reference-${width}-${theme}`);
      cy.get('html').should('have.attr', 'data-report-requests', '0');
      cy.get('[data-testid="ble-settings-drawer"]').then(($drawer) => expect($drawer[0].scrollWidth).to.be.at.most(width + 1));
    }
  });
  it('does not read on tab access, navigation, reopening or waiting and prevents duplicate loading clicks', () => {
    cy.viewport(390, 844);
    cy.visit('/cypress/shipping-report-harness.html?scenario=manual');
    cy.get('html').should('have.attr', 'data-report-requests', '0');
    cy.contains('button', '出荷成績書').click();
    cy.contains('button', '本体から読み取る').should('be.enabled');
    cy.screenshot('shipping-report-manual-idle', { capture: 'viewport' });
    cy.wait(250);
    cy.get('html').should('have.attr', 'data-report-requests', '0');
    cy.contains('button', '概要').click();
    cy.contains('button', '出荷成績書').click();
    cy.get('.ble-settings-close').click();
    cy.contains('button', '設定を開く').click();
    cy.contains('button', '出荷成績書').click();
    cy.get('html').should('have.attr', 'data-report-requests', '0');
    cy.contains('button', '本体から読み取る').click().should('be.disabled').and('have.attr', 'aria-busy', 'true');
    cy.screenshot('shipping-report-manual-loading', { capture: 'viewport' });
    cy.get('html').should('have.attr', 'data-report-requests', '1');
    cy.contains('button', '本体から読み取る').then(($button) => $button[0].click());
    cy.get('html').should('have.attr', 'data-report-requests', '1');
  });
  for (const [width, height] of [[320, 568], [390, 844], [820, 1180], [1280, 800]]) {
    it(`keeps identity, chart and table readable at ${width}px`, () => {
      cy.viewport(width, height);
      cy.visit('/cypress/shipping-report-harness.html?scenario=comparison');
      cy.contains('button', '出荷成績書').click();
      cy.get('[data-testid="shipping-report-panel"]').within(() => {
        cy.contains('SVN-ULEV-BJ-01').should('be.visible');
        cy.get('canvas').should('have.length', 2);
        cy.contains('tr[data-assessment="inside"]', '5.28').should('contain', '仕様範囲内');
        cy.contains('仕様範囲外・比較対象外').should('exist');
        cy.contains('h3', '製造記録の詳細').should('not.exist');
        cy.contains('summary', '仕向地と工場検査の判定').should('not.exist');
        cy.get('h3').should(($headings) => {
          expect([...$headings].slice(-3).map(el => el.textContent)).to.deep.equal(['初期較正', '風速検査', '風速感度チャート']);
        });
        cy.get('details').should('have.length', 2);
        cy.contains('summary', '検査記録の控えを確認').parent().should('not.have.attr', 'open');
        cy.contains('summary', '風洞検査の設備').parent().should('not.have.attr', 'open');
        cy.contains('summary', '風洞検査の設備').click();
        cy.get('details[open] dl').should('contain', 'SVN-WT50').and('contain', '横河電機株式会社 MT210')
          .and('contain', 'L-type Pitot-static tube').and('contain', 'JQA（一般財団法人日本品質保証機構）');
        cy.get('details[open] dd').should('have.length', 4).each(($value) => {
          cy.wrap($value).scrollIntoView().should('be.visible');
          expect($value[0].scrollWidth).to.be.at.most($value[0].clientWidth + 1);
        });
        cy.contains('summary', '風洞検査の設備').click().parent().should('not.have.attr', 'open');
        cy.contains('.ble-settings-message.danger', '第1測定風速 / 0°：工場判定 不合格').scrollIntoView().should('be.visible');
        cy.contains('td', '仕様範囲内').invoke('css', 'color').then((color) => {
          cy.get('td[data-factory-result="1"]').should('have.length', 3).each(($result) => {
            cy.wrap($result).should('have.text', '合格').and('have.css', 'color', color);
          });
        });
      });
      cy.get('html').should('have.attr', 'data-report-requests', '0');
      cy.get('[data-testid="ble-settings-drawer"]').then(($drawer) => {
        expect($drawer[0].scrollWidth).to.be.at.most(width + 1);
      });
    });
  }
  it('shows missing values without fallback zero and unknown model without a public band', () => {
    cy.visit('/cypress/shipping-report-harness.html?scenario=missing');
    cy.contains('button', '出荷成績書').click(); cy.contains('判定不可').should('exist');
    cy.visit('/cypress/shipping-report-harness.html?scenario=unknown&theme=dark');
    cy.contains('button', '出荷成績書').click(); cy.contains('適合判定は行いません').should('exist');
  });
  it('keeps inconsistent records neutral while retaining their numeric values and graph', () => {
    cy.visit('/cypress/shipping-report-harness.html?scenario=inconsistent');
    cy.contains('button', '出荷成績書').click();
    cy.get('[data-testid="shipping-report-panel"]').within(() => {
      cy.contains('合格結果として扱わない').should('exist');
      cy.contains('判定不可（記録不整合）').should('exist');
      cy.contains('仕様範囲内').should('not.exist');
      cy.get('tr[data-assessment="unavailable"]').should('have.length', 9);
      cy.get('canvas').should('exist');
    });
  });
  it('requires reconnection for stale data and does not show an ineffective retry action', () => {
    cy.visit('/cypress/shipping-report-harness.html?scenario=stale');
    cy.contains('button', '出荷成績書').click();
    cy.get('[data-testid="shipping-report-panel"]').within(() => {
      cy.contains('すべての接続端末を切断').should('exist');
      cy.contains('button', '再試行').should('not.exist');
      cy.get('[data-testid="directional-sensitivity-reference"] canvas').should('have.length', 1);
      cy.get('canvas').should('have.length', 1);
    });
  });
  it('distinguishes unsupported firmware from retryable communication errors', () => {
    cy.visit('/cypress/shipping-report-harness.html?scenario=unsupported');
    cy.contains('button', '出荷成績書').click();
    cy.contains('ファームウェアは出荷成績書の読取りに対応していません').should('exist');
    cy.get('[data-testid="shipping-report-panel"]').contains('button', '再試行').should('not.exist');
    cy.visit('/cypress/shipping-report-harness.html?scenario=communication');
    cy.contains('button', '出荷成績書').click();
    cy.get('[data-testid="shipping-report-panel"]').contains('button', '再試行').click();
    cy.get('html').should('have.attr', 'data-report-requests', '1');
  });
});
