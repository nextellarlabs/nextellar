#![no_std]
use soroban_sdk::{contract, contractimpl, Env, Symbol};

/// Counter contract - demonstrates basic state management on Soroban
///
/// This example contract maintains a counter that can be incremented,
/// decremented, and queried. It demonstrates:
/// - Reading/writing contract state
/// - Type-safe contract methods
/// - Basic smart contract patterns
#[contract]
pub struct CounterContract;

#[contractimpl]
impl CounterContract {
    /// Initialize the counter to a starting value
    ///
    /// # Arguments
    /// * `env` - The contract environment
    /// * `initial_count` - The initial counter value
    pub fn initialize(env: Env, initial_count: i32) {
        let key = Symbol::new(&env, "count");
        env.storage().instance().set(&key, &initial_count);
    }

    /// Get the current counter value
    ///
    /// # Arguments
    /// * `env` - The contract environment
    ///
    /// # Returns
    /// Current counter value, or 0 if not initialized
    pub fn get_count(env: Env) -> i32 {
        let key = Symbol::new(&env, "count");
        env.storage()
            .instance()
            .get::<Symbol, i32>(&key)
            .unwrap_or(0)
    }

    /// Increment the counter by 1
    ///
    /// # Arguments
    /// * `env` - The contract environment
    ///
    /// # Returns
    /// The new counter value
    pub fn increment(env: Env) -> i32 {
        let key = Symbol::new(&env, "count");
        let current = env
            .storage()
            .instance()
            .get::<Symbol, i32>(&key)
            .unwrap_or(0);
        let new_value = current.checked_add(1).expect("counter overflow");
        env.storage().instance().set(&key, &new_value);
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
        let key = Symbol::new(&env, "count");
        let current = env
            .storage()
            .instance()
            .get::<Symbol, i32>(&key)
            .unwrap_or(0);
        let new_value = current.checked_sub(1).expect("counter underflow");
        env.storage().instance().set(&key, &new_value);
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
        let key = Symbol::new(&env, "count");
        let current = env
            .storage()
            .instance()
            .get::<Symbol, i32>(&key)
            .unwrap_or(0);
        let new_value = current.checked_add(amount).expect("counter overflow");
        env.storage().instance().set(&key, &new_value);
        new_value
    }

    /// Reset the counter to 0
    ///
    /// # Arguments
    /// * `env` - The contract environment
    pub fn reset(env: Env) {
        let key = Symbol::new(&env, "count");
        env.storage().instance().set(&key, &0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::Env;

    type CounterClient<'a> = CounterContractClient<'a>;

    fn setup(env: &Env) -> CounterClient<'_> {
        env.mock_all_auths();
        let contract_id = env.register(CounterContract, ());
        CounterClient::new(env, &contract_id)
    }

    #[test]
    fn test_default_count_before_initialize() {
        let env = Env::default();
        let client = setup(&env);
        assert_eq!(client.get_count(), 0);
    }

    #[test]
    fn test_initialize_and_get_count() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&42);
        assert_eq!(client.get_count(), 42);

        client.initialize(&-10);
        assert_eq!(client.get_count(), -10);
    }

    #[test]
    fn test_increment() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&0);
        assert_eq!(client.increment(), 1);
        assert_eq!(client.increment(), 2);
        assert_eq!(client.get_count(), 2);
    }

    #[test]
    fn test_increment_from_uninitialized() {
        let env = Env::default();
        let client = setup(&env);
        assert_eq!(client.increment(), 1);
        assert_eq!(client.get_count(), 1);
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_increment_overflow_panics() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&i32::MAX);
        client.increment();
    }

    #[test]
    fn test_decrement() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&5);
        assert_eq!(client.decrement(), 4);
        assert_eq!(client.get_count(), 4);

        client.initialize(&0);
        assert_eq!(client.decrement(), -1);
    }

    #[test]
    #[should_panic(expected = "counter underflow")]
    fn test_decrement_underflow_panics() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&i32::MIN);
        client.decrement();
    }

    #[test]
    fn test_add() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&10);
        assert_eq!(client.add(&5), 15);
        assert_eq!(client.add(&-20), -5);
        assert_eq!(client.add(&0), -5);
        assert_eq!(client.get_count(), -5);
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_add_overflow_panics() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&i32::MAX);
        client.add(&1);
    }

    #[test]
    #[should_panic(expected = "counter overflow")]
    fn test_add_underflow_panics() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&i32::MIN);
        client.add(&-1);
    }

    #[test]
    fn test_reset() {
        let env = Env::default();
        let client = setup(&env);
        client.initialize(&100);
        client.reset();
        assert_eq!(client.get_count(), 0);
    }
}
