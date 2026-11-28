begin;
insert into listing_prices(provider_symbol,price_date,price,currency,source,fetched_at) values
('TRADEGATE:IE00BMC38736','2026-11-17',78.17,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-18',78.85,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-19',76.87,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-20',68.44,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-23',77.83,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-24',71.97,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-25',70.87,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-26',71.76,'EUR','MarketScreener · cierre TRADEGATE',now()),
('TRADEGATE:IE00BMC38736','2026-11-27',73.79,'EUR','MarketScreener · cierre TRADEGATE',now()),
('QUTM.XETRA','2026-11-09',22.435,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-10',22.205,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-11',22.54,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-12',22.26,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-13',21.43,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-16',20.995,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-17',20.09,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-18',20.345,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-19',20.545,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-20',19.212,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-23',20.31,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-24',19.344,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-25',18.928,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-26',20.075,'EUR','MarketScreener · cierre XETRA',now()),
('QUTM.XETRA','2026-11-27',20.675,'EUR','MarketScreener · cierre XETRA',now())
on conflict(provider_symbol,price_date) do nothing;
update instrument_source_state set metadata=jsonb_set(metadata,'{manual_recovery_v1}','{"source": "MarketScreener · cierre TRADEGATE", "url": "https://www.marketscreener.com/quote/etf/VANECK-SEMICONDUCTOR-UCIT-116740059/quotes/", "verified_at": "2026-11-28", "last_date": "2026-11-27", "overlap_dates_verified": 4, "automatic_feed": "blocked_from_server"}'::jsonb) where isin='IE00BMC38736';
update instrument_source_state set metadata=jsonb_set(metadata,'{manual_recovery_v1}','{"source": "MarketScreener · cierre XETRA", "url": "https://www.marketscreener.com/quote/etf/VANECK-QUANTUM-COMPUTING--189259112/quotes/", "verified_at": "2026-11-28", "last_date": "2026-11-27", "overlap_dates_verified": 3, "automatic_feed": "blocked_from_server"}'::jsonb) where isin='IE0007Y8Y157';
commit;
