#![no_std]
use soroban_sdk::{contract, contracterror, contractimpl, contracttype, Address, Env};

/// Approximate number of Stellar ledgers closed per day (~5 seconds per ledger).
pub const DAY_IN_LEDGERS: u32 = 17_280;

/// Minimum remaining instance TTL (~6 days) below which a write extends the
/// contract instance and code TTL.
pub const INSTANCE_LIFETIME_THRESHOLD: u32 = 6 * DAY_IN_LEDGERS;

/// Target TTL (~7 days) applied when extending the contract instance and code
/// on writes so active counter state is not archived.
pub const INSTANCE_BUMP_AMOUNT: u32 = 7 * DAY_IN_LEDGERS;

/// Storage keys for the counter contract.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum DataKey {
    Admin,
    Count,
}

/// Errors returned by the counter contract.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum CounterError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
}

/// Counter contract - demonstrates basic state management on Soroban
///
/// This example contract maintains a counter that can be incremented,
/// decremented, queried, and reset by its admin. It demonstrates:
/// - Reading/writing contract state with instance TTL extension
/// - One-time initialization with stored admin authorization
/// - Type-safe contract methods and errors
#[contract]
pub struct CounterContract;

#[contractimpl]
impl CounterContract {
    /// Initialize the counter with an admin address and starting value.
    ///
    /// Can only be called once; subsequent calls return
    /// [`CounterError::AlreadyInitialized`].
    ///
    /// # Arguments
    /// * `env` - The contract environment
    /// * `admin` - The address authorized to reset the counter
    /// * `initial_count` - The initial counter value
    pub fn initialize(env: Env, admin: Address, initial_count: i32) -> Result<(), CounterError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(CounterError::AlreadyInitialized);
        }

        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Count, &initial_count);
        Self::extend_instance_ttl(&env);
        Ok(())
    }

    /// Return the admin address authorized to reset the counter.
    ///
    /// Returns [`CounterError::NotInitialized`] if `initialize` has not been
    /// called yet.
    pub fn admin(env: Env) -> Result<Address, CounterError> {
        env.storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(CounterError::NotInitialized)
    }

    /// Get the current counter value
    ///
    /// # Arguments
    /// * `env` - The contract environment
    ///
    /// # Returns
    /// Current counter value, or 0 if not initialized
    pub fn get_count(env: Env) -> i32 {
        env.storage().instance().get(&DataKey::Count).unwrap_or(0)
    }

    /// Increment the counter by 1
    ///
    /// # Arguments
    /// * `env` - The contract environment
    ///
    /// # Returns
    /// The new counter value. Panics with "counter overflow" instead of wrapping.
    pub fn increment(env: Env) -> i32 {
        let current: i32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let new_value = current.checked_add(1).expect("counter overflow");
        env.storage().instance().set(&DataKey::Count, &new_value);
        Self::extend_instance_ttl(&env);
        new_value
    }

    /// Decrement the counter by 1
    ///
    /// # Arguments
    /// * `env` - The contract environment
    ///
    /// # Returns
    /// The new counter value
    pub fn decrement(env: Env) -> i32 {
        let current: i32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let new_value = current.checked_sub(1).expect("counter underflow");
        env.storage().instance().set(&DataKey::Count, &new_value);
        Self::extend_instance_ttl(&env);
        new_value
    }

    /// Increment the counter by a specified amount
    ///
    /// # Arguments
    /// * `env` - The contract environment
    /// * `amount` - The amount to add
    ///
    /// # Returns
    /// The new counter value
    pub fn add(env: Env, amount: i32) -> i32 {
        let current: i32 = env.storage().instance().get(&DataKey::Count).unwrap_or(0);
        let new_value = current.checked_add(amount).expect("counter overflow");
        env.storage().instance().set(&DataKey::Count, &new_value);
        Self::extend_instance_ttl(&env);
        new_value
    }

    /// Reset the counter to 0. Requires the stored admin's authorization.
    ///
    /// Returns [`CounterError::NotInitialized`] if `initialize` has not been
    /// called yet.
    ///
    /// # Arguments
    /// * `env` - The contract environment
    pub fn reset(env: Env) -> Result<(), CounterError> {
        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(CounterError::NotInitialized)?;
        admin.require_auth();

        env.storage().instance().set(&DataKey::Count, &0_i32);
        Self::extend_instance_ttl(&env);
        Ok(())
    }

    fn extend_instance_ttl(env: &Env) {
        env.storage()
            .instance()
            .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::{
        testutils::{
            storage::Instance as _, Address as _, Ledger as _, MockAuth, MockAuthInvoke,
        },
        Env, IntoVal,
    };

    fn setup(env: &Env, initial_count: i32) -> (CounterContractClient<'_>, Address, Address) {
        let contract_id = env.register(CounterContract, ());
        let client = CounterContractClient::new(env, &contract_id);
        let admin = Address::generate(env);
        client.initialize(&admin, &initial_count);
        (client, admin, contract_id)
    }

    #[test]
    fn test_initialize_sets_admin_and_count() {
        let env = Env::default();
        let (client, admin, _contract_id) = setup(&env, 42);

        assert_eq!(client.admin(), admin);
        assert_eq!(client.get_count(), 42);
    }

    #[test]
    fn test_double_initialize_rejected() {
        let env = Env::default();
        let (client, admin, _contract_id) = setup(&env, 42);
        let attacker = Address::generate(&env);

        let result = client.try_initialize(&attacker, &0);

        assert_eq!(result, Err(Ok(CounterError::AlreadyInitialized)));
        assert_eq!(client.admin(), admin);
        assert_eq!(client.get_count(), 42);
    }

    #[test]
    fn test_increment() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, 0);

        let value = client.increment();
        assert_eq!(value, 1);
        assert_eq!(client.get_count(), 1);
    }

    #[test]
    fn test_decrement() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, 5);

        let value = client.decrement();
        assert_eq!(value, 4);
        assert_eq!(client.get_count(), 4);
    }

    #[test]
    fn test_add() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, 10);

        let value = client.add(&5);
        assert_eq!(value, 15);
        assert_eq!(client.get_count(), 15);
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_increment_overflow_panics() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, i32::MAX);

        client.increment();
    }

    #[test]
    #[should_panic(expected = "counter underflow")]
    fn test_decrement_underflow_panics() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, i32::MIN);

        client.decrement();
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_add_overflow_panics() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, i32::MAX);

        client.add(&1);
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_add_underflow_panics() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, i32::MIN);

        client.add(&-1);
    }

    #[test]
    fn test_get_count() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, 42);

        assert_eq!(client.get_count(), 42);
    }

    #[test]
    fn test_reset_by_admin_succeeds() {
        let env = Env::default();
        env.mock_all_auths();
        let (client, admin, _contract_id) = setup(&env, 100);

        client.reset();

        assert_eq!(client.get_count(), 0);
        assert_eq!(env.auths()[0].0, admin);
    }

    #[test]
    fn test_reset_without_auth_fails() {
        let env = Env::default();
        let (client, _admin, _contract_id) = setup(&env, 100);

        env.set_auths(&[]);
        let result = client.try_reset();

        assert!(result.is_err());
        assert_eq!(client.get_count(), 100);
    }

    #[test]
    fn test_reset_by_non_admin_fails() {
        let env = Env::default();
        let (client, _admin, contract_id) = setup(&env, 100);
        let stranger = Address::generate(&env);

        env.mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "reset",
                args: ().into_val(&env),
                sub_invokes: &[],
            },
        }]);

        let result = client.try_reset();

        assert!(result.is_err());
        assert_eq!(client.get_count(), 100);
    }

    #[test]
    fn test_reset_before_initialize_fails() {
        let env = Env::default();
        let contract_id = env.register(CounterContract, ());
        let client = CounterContractClient::new(&env, &contract_id);

        assert_eq!(client.try_reset(), Err(Ok(CounterError::NotInitialized)));
        assert_eq!(client.try_admin(), Err(Ok(CounterError::NotInitialized)));
    }

    #[test]
    fn test_writes_extend_instance_ttl() {
        let env = Env::default();
        env.mock_all_auths();
        let (client, _admin, contract_id) = setup(&env, 10);

        let read_ttl = || env.as_contract(&contract_id, || env.storage().instance().get_ttl());

        // initialize extends TTL to INSTANCE_BUMP_AMOUNT
        assert_eq!(read_ttl(), INSTANCE_BUMP_AMOUNT);

        // Advance past the threshold window so remaining TTL falls below INSTANCE_LIFETIME_THRESHOLD
        let step = (INSTANCE_BUMP_AMOUNT - INSTANCE_LIFETIME_THRESHOLD) + 1;

        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        assert!(read_ttl() < INSTANCE_LIFETIME_THRESHOLD);
        client.increment();
        assert_eq!(read_ttl(), INSTANCE_BUMP_AMOUNT);

        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        assert!(read_ttl() < INSTANCE_LIFETIME_THRESHOLD);
        client.decrement();
        assert_eq!(read_ttl(), INSTANCE_BUMP_AMOUNT);

        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        assert!(read_ttl() < INSTANCE_LIFETIME_THRESHOLD);
        client.add(&5);
        assert_eq!(read_ttl(), INSTANCE_BUMP_AMOUNT);

        env.ledger()
            .set_sequence_number(env.ledger().sequence() + step);
        assert!(read_ttl() < INSTANCE_LIFETIME_THRESHOLD);
        client.reset();
        assert_eq!(read_ttl(), INSTANCE_BUMP_AMOUNT);
    }
}
