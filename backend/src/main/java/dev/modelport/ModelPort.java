package dev.modelport;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class ModelPort {
    public static void main(String[] args) {
        SpringApplication.run(ModelPort.class, args);
    }
}
