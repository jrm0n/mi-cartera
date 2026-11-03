begin;
insert into public.fund_navs(isin,nav_date,nav,currency,source,fetched_at) values
('LU0270816068','2024-10-30',37.2245,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-01',37.3598,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-04',37.4357,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-05',37.4528,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-06',37.415,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-07',37.9505,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-08',37.695,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-11',37.366,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-12',36.5293,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-13',36.7477,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-14',36.1787,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-15',36.1164,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-18',35.5163,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-19',36.0179,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-20',36.0603,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-21',35.9851,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-22',36.3248,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-25',36.639,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-26',36.1878,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-27',35.5765,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-28',35.2326,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-11-29',35.4107,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-02',36.1991,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-03',36.3089,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-04',37.0747,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-05',37.0834,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-06',37.0843,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-09',37.0275,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-10',36.7208,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-11',36.7708,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-12',36.4896,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-13',36.988,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-16',36.6392,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-17',36.5567,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-18',37.3051,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-19',36.6047,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-20',36.0719,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-23',36.6194,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-27',36.8895,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2024-12-30',36.4384,'USD','MarketScreener · VL histórico',now()),
('LU0270816068','2025-01-02',36.0202,'USD','MarketScreener · VL histórico',now())
on conflict(isin,nav_date) do nothing;
-- Accept continuity only after inspecting every stored date; never fill closed sessions.
with dates as (
 select nav_date,lag(nav_date) over(order by nav_date) previous from public.fund_navs where isin='LU0270816068'
), stats as (
 select min(nav_date)::text first_date,max(nav_date)::text last_date,count(*) date_count,
 count(*) filter(where nav_date-previous>14) gaps from dates
)
update public.instrument_source_state s set metadata=jsonb_set(s.metadata,'{history_v1}',
 (s.metadata->'history_v1')||jsonb_build_object(
 'status','available','error',null,'repair_gap',null,'next_to',null,'unavailable_intervals','[]'::jsonb,
 'source','Financial Times / Morningstar y MarketScreener · VL histórico',
 'coverage_audit',jsonb_build_object('version',2,'status','checked','max_gap_days',14,'date_count',t.date_count,'first_date',t.first_date,'last_date',t.last_date,'checked_at',now()),
 'recovered_intervals',coalesce(s.metadata->'history_v1'->'recovered_intervals','[]'::jsonb)||jsonb_build_array(jsonb_build_object('from','2024-10-30','to','2025-01-02','rows',41,'verification','{"isin": "LU0270816068", "currency": "USD", "source": "MarketScreener · VL histórico", "url": "https://www.marketscreener.com/quote/fund/SCHRODER-ISF-TAIWANESE-EQ-103239468/", "anchors": [{"date": "2026-11-02", "price": 86.9458}, {"date": "2026-10-30", "price": 86.8101}, {"date": "2026-10-29", "price": 89.4405}], "verified_at": "2026-11-03T20:59:09.495Z"}'::jsonb))
 )) from stats t where s.isin='LU0270816068' and t.gaps=0;
commit;
select count(*) as recovered from public.fund_navs where isin='LU0270816068' and nav_date between '2024-10-30' and '2025-01-02';
