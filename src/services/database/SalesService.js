/**
 * Sales Service - Handles all sales/transaction operations
 *
 * This is the core POS service handling:
 * - Transaction initialization
 * - Cart management
 * - Counter sales (cash)
 * - Credit sales (deferred payment)
 * - Stock deduction/restoration
 */

import db from './DatabaseService';
import { localDay, localDayOf } from './businessDay';
import ProductsService from './ProductsService';

class SalesService {
  // ==================== TRANSACTION INITIALIZATION ====================

  /**
   * Initialize a new transaction and return the transaction ID
   */
  async initTransaction(userId = null) {
    // Reuse a sale that was opened but never completed. The register opens
    // one every time it is shown, so without this each visit to the screen
    // left another empty transaction behind. Checkout replaces the lines
    // with whatever is in the cart, so nothing stale is carried over.
    const open = await db.query(
      `SELECT id FROM transaction_headers
       WHERE transaction_status IN ('Init', 'Pending') AND is_active = 1
       ORDER BY id DESC LIMIT 1`
    );
    if (open.length > 0) {
      return open[0].id;
    }

    const transactionId = await db.getNextTransactionId();
    const now = new Date().toISOString();

    await db.run(
      `INSERT INTO transaction_headers
        (id, transaction_status, sales_type, is_active, created_at, updated_at, created_by)
       VALUES (?, 'Init', 'Counter', 1, ?, ?, ?)`,
      [transactionId, now, now, userId]
    );

    return transactionId;
  }

  /**
   * Get transaction by ID
   */
  async getTransaction(transactionId) {
    const transactions = await db.query(
      `SELECT
        th.*,
        c.name as customer_name
      FROM transaction_headers th
      LEFT JOIN customers c ON th.customer_id = c.id
      WHERE th.id = ?`,
      [transactionId]
    );
    return transactions[0] || null;
  }

  /**
   * Get transaction with details
   */
  async getTransactionWithDetails(transactionId) {
    const transaction = await this.getTransaction(transactionId);

    if (!transaction) {
      return null;
    }

    const details = await db.query(
      `SELECT
        td.*,
        p.name as product_name,
        p.description as product_description
      FROM transaction_details td
      JOIN products p ON td.product_id = p.id
      WHERE td.transaction_id = ?`,
      [transactionId]
    );

    return {
      ...transaction,
      items: details
    };
  }

  // ==================== CART OPERATIONS ====================

  /**
   * Add or update item in cart
   */
  async updateCart(transactionId, item) {
    const now = new Date().toISOString();

    // Check if item exists in cart
    const existing = await db.query(
      'SELECT * FROM transaction_details WHERE transaction_id = ? AND product_id = ?',
      [transactionId, item.productId]
    );

    // Get product details
    const product = await ProductsService.getProductById(item.productId);

    if (!product) {
      throw new Error('Product not found');
    }

    // Quantities can be fractional (1.5 kg), but never zero or negative.
    const qty = Number(item.qty);
    const discount = Number(item.discount) || 0;

    if (!(qty > 0)) {
      throw new Error(`Enter a quantity for ${product.name}`);
    }

    if (discount < 0 || discount > product.selling_price) {
      throw new Error(`The discount on ${product.name} is more than its price`);
    }

    const sellingPrice = product.selling_price - discount;
    const price = sellingPrice * qty;

    if (existing.length > 0) {
      // Update existing cart item
      await db.run(
        `UPDATE transaction_details SET
          qty = ?,
          discount = ?,
          selling_price = ?,
          price = ?
        WHERE transaction_id = ? AND product_id = ?`,
        [qty, discount, sellingPrice, price, transactionId, item.productId]
      );
    } else {
      // Insert new cart item
      await db.run(
        `INSERT INTO transaction_details
          (transaction_id, product_id, qty, cost_price, selling_price, discount, price, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          transactionId,
          item.productId,
          qty,
          product.cost_price,
          sellingPrice,
          discount,
          price,
          now
        ]
      );
    }

    // Update transaction status to Pending
    await db.run(
      "UPDATE transaction_headers SET transaction_status = 'Pending', updated_at = ? WHERE id = ?",
      [now, transactionId]
    );

    return this.getTransactionWithDetails(transactionId);
  }

  /**
   * Remove item from cart
   */
  async removeFromCart(transactionId, productId) {
    await db.run(
      'DELETE FROM transaction_details WHERE transaction_id = ? AND product_id = ?',
      [transactionId, productId]
    );

    return this.getTransactionWithDetails(transactionId);
  }

  /**
   * Clear cart (delete all items)
   */
  async clearCart(transactionId) {
    await db.run('DELETE FROM transaction_details WHERE transaction_id = ?', [transactionId]);
    return { success: true };
  }

  // ==================== COUNTER SALE (CASH) ====================

  /**
   * Complete a counter sale (cash payment)
   */
  async checkoutCounterSale(transactionId, saleData) {
    return db.withTransaction(() => this.finalizeSale(transactionId, saleData, 'Counter'));
  }

  /**
   * Shared body of both checkout paths.
   *
   * Everything here runs inside one SQLite transaction: if the header update
   * fails after stock has been deducted, the whole sale rolls back rather
   * than leaving the shop short of inventory it never sold.
   */
  async finalizeSale(transactionId, saleData, salesType) {
    const now = new Date().toISOString();

    const header = await this.getTransaction(transactionId);
    if (!header) {
      throw new Error('Transaction not found');
    }

    if (header.transaction_status === 'Done') {
      throw new Error('This sale has already been completed');
    }

    // Get all items in the transaction
    const items = await db.query(
      'SELECT * FROM transaction_details WHERE transaction_id = ?',
      [transactionId]
    );

    if (items.length === 0) {
      throw new Error('No items in cart');
    }

    // Deduct stock for all items. decrementStock refuses to go below zero in
    // the same statement it writes, so no separate validation pass is needed.
    await this.deductStock(items);

    // Calculate totals
    const billAmount = items.reduce((sum, item) => sum + item.price, 0);
    const discountOnItems = items.reduce((sum, item) => sum + (item.discount * item.qty), 0);
    const discountOnTotal = Number(saleData.discountOnTotal) || 0;
    const taxPercent = parseFloat(saleData.tax || '0') || 0;

    if (discountOnTotal < 0 || discountOnTotal > billAmount) {
      throw new Error('The discount is more than the bill');
    }

    if (taxPercent < 0) {
      throw new Error('Tax cannot be negative');
    }

    const subtotal = billAmount - discountOnTotal;
    const taxAmount = subtotal * (taxPercent / 100);
    const netAmount = subtotal + taxAmount;

    // Update transaction header
    await db.run(
      `UPDATE transaction_headers SET
        bill_amount = ?,
        net_amount = ?,
        amount_paid = ?,
        tax = ?,
        tax_amount = ?,
        discount_on_items = ?,
        discount_on_total = ?,
        sales_type = ?,
        transaction_status = 'Done',
        customer_id = ?,
        is_active = 1,
        created_by = COALESCE(?, created_by),
        updated_at = ?
      WHERE id = ?`,
      [
        billAmount,
        netAmount,
        // A counter sale always settles in full; anything the customer hands
        // over beyond the bill is change, not takings.
        salesType === 'Credit' ? Number(saleData.amountPaid) || 0 : netAmount,
        saleData.tax || '0',
        taxAmount,
        discountOnItems,
        discountOnTotal,
        salesType,
        saleData.customerId || null,
        // Whoever charged the sale, so a till that comes up short can be
        // traced to a shift.
        saleData.cashierId || null,
        now,
        transactionId
      ]
    );

    if (salesType === 'Credit') {
      await this.recordCreditTransaction(
        saleData.customerId,
        transactionId,
        netAmount,
        Number(saleData.amountPaid) || 0,
        'Sale'
      );
    }

    return this.getTransactionWithDetails(transactionId);
  }

  // ==================== CREDIT SALE ====================

  /**
   * Complete a credit sale (deferred payment)
   */
  async checkoutCreditSale(transactionId, saleData) {
    if (!saleData.customerId) {
      throw new Error('Customer is required for credit sales');
    }

    return db.withTransaction(() => this.finalizeSale(transactionId, saleData, 'Credit'));
  }

  // ==================== STOCK MANAGEMENT ====================

  /**
   * Check every line has stock without writing anything.
   * Used by the register to warn before the cashier reaches checkout.
   */
  async validateStock(items) {
    for (const item of items) {
      const product = await ProductsService.getProductById(item.product_id);
      if (product && product.track_stock === 0) continue;

      const stock = await ProductsService.getStock(item.product_id);

      if (stock.qty < item.qty) {
        throw new Error(
          `Insufficient stock for "${product?.name || 'product'}". Available: ${stock.qty}, Requested: ${item.qty}`
        );
      }
    }
    return true;
  }

  /**
   * Deduct stock for all items in a transaction.
   * Non-stocked lines (services, fees) are billed but not counted.
   */
  async deductStock(items) {
    for (const item of items) {
      const product = await ProductsService.getProductById(item.product_id);
      if (product && product.track_stock === 0) continue;
      await ProductsService.decrementStock(item.product_id, item.qty);
    }
  }

  /**
   * Restore stock for all items in a transaction (for returns/deletions)
   */
  async restoreStock(items) {
    for (const item of items) {
      const product = await ProductsService.getProductById(item.product_id);
      if (product && product.track_stock === 0) continue;
      await ProductsService.incrementStock(item.product_id, item.qty);
    }
  }

  // ==================== CREDIT TRANSACTIONS ====================

  /**
   * Record a credit transaction. `by` is who took the money; `at` lets one
   * payment spread over several sales share a single time, so it lists once.
   */
  async recordCreditTransaction(customerId, transactionId, billAmount, amountPaid, type = 'Sale', { by = null, at } = {}) {
    const now = at || new Date().toISOString();

    // Get current balance for customer
    const pointer = await db.query(
      'SELECT * FROM credit_transactions_pointer WHERE customer_id = ?',
      [customerId]
    );

    let currentBalance = 0;
    let seqPointer = 0;

    if (pointer.length > 0) {
      currentBalance = pointer[0].balance_amount || 0;
      seqPointer = pointer[0].seq_pointer || 0;
    }

    // Calculate new balance.
    //
    // 'SaleRevert' has to move the balance back by exactly what the sale put
    // on it; leaving it unchanged (the old default branch) meant a reversed
    // credit sale still showed as money owed forever.
    let newBalance;
    let totalDebt;

    if (type === 'Sale') {
      newBalance = currentBalance + (billAmount - amountPaid);
      totalDebt = currentBalance + billAmount;
    } else if (type === 'Payment') {
      newBalance = currentBalance - amountPaid;
      totalDebt = currentBalance;
    } else if (type === 'SaleRevert') {
      newBalance = currentBalance - (billAmount - amountPaid);
      totalDebt = currentBalance - billAmount;
    } else {
      newBalance = currentBalance;
      totalDebt = currentBalance;
    }

    // Insert credit transaction record
    await db.run(
      `INSERT INTO credit_transactions
        (customer_id, transaction_id, amount_paid, bill_amount, balance, total_debt, type, created_at, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [customerId, transactionId, amountPaid, billAmount, newBalance, totalDebt, type, now, by]
    );

    // Update or insert pointer
    if (pointer.length > 0) {
      await db.run(
        'UPDATE credit_transactions_pointer SET balance_amount = ?, seq_pointer = seq_pointer + 1 WHERE customer_id = ?',
        [newBalance, customerId]
      );
    } else {
      await db.run(
        'INSERT INTO credit_transactions_pointer (customer_id, seq_pointer, balance_amount) VALUES (?, 1, ?)',
        [customerId, newBalance]
      );
    }

    return { customerId, balance: newBalance };
  }

  // ==================== SALE DELETION (RETURNS) ====================

  /**
   * Delete/revert a sale (restores stock)
   */
  async deleteSale(transactionId) {
    return db.withTransaction(async () => {
      const transaction = await this.getTransaction(transactionId);

      if (!transaction) {
        throw new Error('Transaction not found');
      }

      // Reversing twice would put the goods back on the shelf twice and
      // credit the customer twice, so a sale can only be reversed once.
      if (transaction.is_active === 0) {
        throw new Error('This sale has already been reversed');
      }

      const wasCompleted = transaction.transaction_status === 'Done';

      const items = await db.query(
        'SELECT * FROM transaction_details WHERE transaction_id = ?',
        [transactionId]
      );

      // Stock only goes back if it was ever taken out. Abandoning a cart that
      // never reached checkout must not invent inventory.
      if (wasCompleted) {
        await this.restoreStock(items);
      }

      const now = new Date().toISOString();

      await db.run(
        `UPDATE transaction_headers
         SET is_active = 0, transaction_status = ?, updated_at = ?
         WHERE id = ?`,
        [wasCompleted ? 'Reversed' : 'Cancelled', now, transactionId]
      );

      // If credit sale, take the debt back off the customer's balance
      if (wasCompleted && transaction.sales_type === 'Credit' && transaction.customer_id) {
        await this.recordCreditTransaction(
          transaction.customer_id,
          transactionId,
          transaction.net_amount,
          transaction.amount_paid,
          'SaleRevert'
        );

        await db.run(
          'UPDATE credit_transactions SET is_reverted = 1 WHERE transaction_id = ? AND type = ?',
          [transactionId, 'Sale']
        );
      }

      return { success: true };
    });
  }

  // ==================== TRANSACTION QUERIES ====================

  /**
   * Get today's transactions
   */
  async getTodayTransactions() {
    const today = localDay();

    const transactions = await db.query(
      `SELECT
        th.*,
        c.name as customer_name
      FROM transaction_headers th
      LEFT JOIN customers c ON th.customer_id = c.id
      WHERE ${localDayOf('th.created_at')} = ?
        AND th.transaction_status = 'Done'
        AND th.is_active = 1
      ORDER BY th.created_at DESC`,
      [today]
    );

    return transactions;
  }

  /**
   * Completed and reversed sales in a date range, newest first, with how
   * many items each one had, the list a shopkeeper picks a sale from.
   */
  async getTransactionsByDateRange(startDate, endDate) {
    const transactions = await db.query(
      `SELECT
        th.*,
        c.name as customer_name,
        u.name as cashier_name,
        (SELECT COALESCE(SUM(qty), 0) FROM transaction_details
          WHERE transaction_id = th.id) as items_count,
        -- What was handed over at the till. A credit sale's amount_paid
        -- also grows with later account payments, so its deposit is read
        -- from the ledger instead.
        CASE WHEN th.sales_type = 'Credit'
          THEN (SELECT COALESCE(SUM(amount_paid), 0) FROM credit_transactions
                WHERE transaction_id = th.id AND type = 'Sale')
          ELSE th.amount_paid END as paid_at_sale
      FROM transaction_headers th
      LEFT JOIN customers c ON th.customer_id = c.id
      LEFT JOIN users u ON th.created_by = u.id
      WHERE ${localDayOf('th.created_at')} BETWEEN ? AND ?
        AND th.transaction_status IN ('Done', 'Reversed')
      ORDER BY th.created_at DESC, th.id DESC`,
      [startDate, endDate]
    );

    return transactions;
  }

  /**
   * Payments customers made on their accounts in a date range, newest
   * first, one row per payment however many sales it was spread over.
   */
  async getPaymentsByDateRange(startDate, endDate) {
    return db.query(
      `SELECT
        ct.customer_id,
        c.name as customer_name,
        ct.created_by,
        u.name as taken_by_name,
        ct.created_at,
        SUM(ct.amount_paid) as amount
      FROM credit_transactions ct
      LEFT JOIN customers c ON ct.customer_id = c.id
      LEFT JOIN users u ON ct.created_by = u.id
      WHERE ct.type = 'Payment' AND ${localDayOf('ct.created_at')} BETWEEN ? AND ?
      GROUP BY ct.customer_id, ct.created_at, ct.created_by
      ORDER BY ct.created_at DESC`,
      [startDate, endDate]
    );
  }

  /**
   * Get credit transactions for a customer
   */
  async getCustomerCreditHistory(customerId) {
    const history = await db.query(
      `SELECT * FROM credit_transactions
       WHERE customer_id = ? AND is_reverted = 0
       ORDER BY created_at DESC`,
      [customerId]
    );

    return history;
  }
}

export default new SalesService();
