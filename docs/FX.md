# Foreign currency receivables

The ledger reports in INR paise. On the Invoices & Payments page, an administrator can book a foreign currency receivable with its original minor units, an independently documented historical exchange quote and a booking date in an open period. USD, EUR, GBP, AED, SGD, AUD and CAD have two decimal places; JPY has zero; KWD, BHD and OMR have three.

The exchange quote is a rational number of INR paise per foreign minor unit. For example, USD 10.00 is 1,000 cents. With an INR 83 per USD quote, enter numerator 83 and denominator 1. The invoice books 83,000 paise using integer arithmetic and half-up rounding.

An administrator can settle part or all of the receivable against an independently imported, unused INR bank credit, specifying the foreign amount settled, conversion fee and statement reference. Partial carrying values use cumulative allocation, with the final settlement absorbing any rounding remainder. The journal debits bank and fees, credits foreign receivables and recognizes the actual realized exchange gain or loss. Database constraints prevent credit reuse and inconsistent journal entries.

Bank evidence supporting a posted foreign settlement cannot be invalidated by an import rollback, even through a direct runtime database write. The integrity report checks for invalidated or multiply used credits as well as the exact journal legs and carrying amounts.

Provider exchange quotations and conversion statements must be obtained independently. This workflow does not initiate foreign payments, support foreign bank account balances or perform period-end unrealized currency revaluation.
