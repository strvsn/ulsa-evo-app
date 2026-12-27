import { DEFAULT_LANDING_PAGE_URL } from '../../config/appInformation';

export const HeaderBrand = ({light}:{light?:boolean}) => (
  <div className="header-brand-lockup">
    <a
      className="header-brand-link"
      href={DEFAULT_LANDING_PAGE_URL}
      target="_blank"
      rel="noreferrer noopener"
      aria-label="STRVSN ULSA EVO 公開サイトを開く"
    >
      <img
        src={light ? '/logo-inverse.png' : '/logo.png'}
        alt="STRVSN Logo"
        className="header-logo"
        width={1000}
        height={263}
        decoding="sync"
      />
    </a>
  </div>
);
